'use strict';

const { OUTCOME, ProviderResult, classifyFailure } = require('../providerResult');

// HonkIO message statuses that mean the code was accepted for delivery.
const SUCCESS = new Set(['QUEUED', 'SENT', 'DELIVERED']);
// HonkIO refusal codes that are an explicit risk or policy block (answered 422), whatever the HTTP
// status. Setup faults (NO_SENDING_NUMBER, CODE_MESSAGE_INVALID) are not blocks: they fall through
// to the HTTP status mapping (HonkIO answers 422, so the Function answers 400 provider_http_error).
const BLOCK_CODES = new Set([
    'OPT_OUT_BLOCKED',
    'NON_CANADIAN_NUMBER',
    'NOT_A_MOBILE_NUMBER',
    'UNDELIVERABLE_NUMBER',
    'RESERVED_DESTINATION',
    'SENDING_PAUSED',
    'ALLOW_LIST_BLOCKED',
    'DENY_LIST_BLOCKED',
]);
// HonkIO refusal code that is carrier throttling (HTTP 503 from HonkIO): answered 429 like HTTP 429.
const THROTTLE_CODE = 'CARRIER_THROTTLED';
// HonkIO refusal code meaning the carrier did not answer in time and the code may or may not have
// been sent (HTTP 503 from HonkIO): answered 504, so Entra treats it like a provider timeout.
const TIMEOUT_CODE = 'CARRIER_TIMEOUT';
// A HonkIO test key (mk_test_) answers 2xx with mode TEST and sends nothing. It is still accepted so a
// test key can check the wiring, but the normalized status logged in provider_response_processed is
// TEST_MODE instead of the HonkIO status, so it stands out in Application Insights.
const TEST_MODE_STATUS = 'TEST_MODE';
const LOCALE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;

const provider = Object.freeze({
    name: 'honkio',
    authenticationMode: 'apiKey',
    credentialSpec: Object.freeze({ mode: 'apiKey', keyVaultSecretName: 'honkio-api-key' }),

    createRequest({ channel, endpoint, delivery, credential }) {
        // HonkIO delivers sign-in codes by SMS only.
        if (channel !== 'sms') throw new Error('HonkIO supports SMS only');
        const headers = {
            Authorization: ['Bearer', credential.secret].join(' '),
            'Content-Type': 'application/json',
            Accept: 'application/json',
        };
        const locale = delivery.locale?.trim();
        if (locale && LOCALE.test(locale)) headers['Accept-Language'] = locale;
        return {
            url: endpoint,
            method: 'POST',
            headers,
            body: JSON.stringify({ to: delivery.phoneNumber, body: delivery.message }),
        };
    },

    interpretResponse(response) {
        const json = response.json && typeof response.json === 'object' && !Array.isArray(response.json)
            ? response.json : null;
        let outcome = OUTCOME.FAIL;
        let status = null;
        let recognized = false;
        // Acceptance needs a message ID so Function logs can be joined to HonkIO records.
        const messageId = typeof json?.id === 'string' && json.id.trim() ? json.id : null;
        if (response.ok) {
            const raw = typeof json?.status === 'string' ? json.status.toUpperCase() : null;
            recognized = SUCCESS.has(raw);
            status = recognized ? raw : null;
            if (recognized && messageId) {
                outcome = OUTCOME.CONTINUE;
                if (typeof json.mode === 'string' && json.mode.toUpperCase() === 'TEST') status = TEST_MODE_STATUS;
            }
        } else if (typeof json?.code === 'string' && BLOCK_CODES.has(json.code)) {
            outcome = OUTCOME.BLOCK;
            status = json.code;
            recognized = true;
        }
        // Precedence on a non-2xx reply: an explicit block code wins over the HTTP status;
        // CARRIER_THROTTLED is a throttle and CARRIER_TIMEOUT a timeout whatever the status.
        let httpStatus;
        if (!response.ok && json?.code === THROTTLE_CODE) httpStatus = 429;
        if (!response.ok && json?.code === TIMEOUT_CODE) httpStatus = 504;
        const failureReason = outcome === OUTCOME.BLOCK && !response.ok ? 'provider_blocked'
            : response.ok && response.validJson && !messageId ? 'missing_provider_message_id'
            : classifyFailure({
                providerHttpStatus: response.providerHttpStatus,
                outcome,
                statusRecognized: recognized,
                validJson: response.validJson,
            });
        return new ProviderResult({
            outcome,
            statusRecognized: recognized,
            providerHttpStatus: response.providerHttpStatus,
            providerMessageId: response.ok ? messageId : null,
            providerStatusName: status,
            failureReason,
            ...(httpStatus ? { httpStatus } : {}),
        });
    },
});

module.exports = provider;
