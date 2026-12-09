'use strict';

const { OUTCOME, ProviderResult, classifyFailure } = require('../providerResult');

// HonkIO message statuses that mean the code was accepted for delivery.
const SUCCESS = new Set(['QUEUED', 'SENT', 'DELIVERED']);
// HonkIO refusal codes that are an explicit policy block (answered 422), whatever the HTTP status.
const BLOCK_CODES = new Set([
    'OPT_OUT_BLOCKED',
    'NON_CANADIAN_NUMBER',
    'NOT_A_MOBILE_NUMBER',
    'UNDELIVERABLE_NUMBER',
    'RESERVED_DESTINATION',
    'CODE_MESSAGE_INVALID',
    'NO_SENDING_NUMBER',
    'SENDING_PAUSED',
    'ALLOW_LIST_BLOCKED',
    'DENY_LIST_BLOCKED',
]);
// HonkIO refusal code that is carrier throttling (HTTP 503 from HonkIO): answered 429 like HTTP 429.
const THROTTLE_CODE = 'CARRIER_THROTTLED';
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
        if (response.ok) {
            const raw = typeof json?.status === 'string' ? json.status.toUpperCase() : null;
            recognized = SUCCESS.has(raw);
            status = recognized ? raw : null;
            if (recognized) outcome = OUTCOME.CONTINUE;
        } else if (typeof json?.code === 'string' && BLOCK_CODES.has(json.code)) {
            outcome = OUTCOME.BLOCK;
            status = json.code;
            recognized = true;
        }
        // Precedence on a non-2xx reply: an explicit block code wins over the HTTP status;
        // CARRIER_THROTTLED is a throttle whatever the status.
        const throttled = !response.ok && json?.code === THROTTLE_CODE;
        const httpStatus = throttled ? 429 : undefined;
        const failureReason = outcome === OUTCOME.BLOCK && !response.ok ? 'provider_blocked'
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
            providerMessageId: response.ok && typeof json?.id === 'string' ? json.id : null,
            providerStatusName: status,
            failureReason,
            ...(httpStatus ? { httpStatus } : {}),
        });
    },
});

module.exports = provider;
