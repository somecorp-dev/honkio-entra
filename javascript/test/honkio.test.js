'use strict';

const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const { CompactEncrypt } = require('jose');
const { SecretClient } = require('@azure/keyvault-secrets');
const providers = require('../src/functions/providers');
const jwe = require('../src/functions/jwe');
const { CredentialTokenService, credentialTokenService } = require('../src/functions/credentials');

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
let handler;
const originalLoad = Module._load;
const registration = mock.method(Module, '_load', function (name, ...args) {
    if (name === './providers') {
        return { selectProvider: (...a) => providers.selectProvider(...a) };
    }
    if (name === './jwe') {
        return { decryptDeliveryContext: (...a) => jwe.decryptDeliveryContext(...a) };
    }
    if (name === '@azure/functions') {
        return { app: { hook: { appStart() {}, appTerminate() {} }, http: (_n, o) => { handler = o.handler; } } };
    }
    return originalLoad.call(this, name, ...args);
});
try {
    require('../src/functions/SendOtp');
} finally {
    registration.mock.restore();
}

const ENDPOINT = 'https://api.honkio.ca/v1/codes';
const envKeys = [
    'EPP_PROVIDER_NAME', 'EPP_PROVIDER_SMS_ENDPOINT', 'EPP_PROVIDER_VOICE_ENDPOINT',
    'EPP_PROVIDER_AUTH_MODE', 'EPP_PROVIDER_TIMEOUT_MS', 'KEY_VAULT_URL', 'EPP_DECRYPTION_KEY_PEM',
    'EPP_KEY_VAULT_CACHE_ENABLED',
];
const baseDelivery = {
    nonce: 'NONCE-1',
    phoneNumber: '+15145550142',
    message: 'Votre code est 012345.',
    otp: '012345',
    locale: 'fr-CA',
};
let savedEnv;
let service;
let fetchMock;
let getSecret;
let records;

beforeEach(() => {
    savedEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    for (const key of envKeys) delete process.env[key];
    Object.assign(process.env, {
        EPP_DECRYPTION_KEY_PEM: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        KEY_VAULT_URL: 'https://unit-test.vault.azure.net',
        EPP_PROVIDER_NAME: 'honkio',
        EPP_PROVIDER_AUTH_MODE: 'apiKey',
        EPP_PROVIDER_SMS_ENDPOINT: ENDPOINT,
        EPP_PROVIDER_VOICE_ENDPOINT: ENDPOINT,
    });
    service = new CredentialTokenService();
    mock.method(credentialTokenService, 'getCredentials', (...a) => service.getCredentials(...a));
    getSecret = mock.method(SecretClient.prototype, 'getSecret', async () => ({ value: 'PRIVATE-API-KEY' }));
    fetchMock = mock.method(global, 'fetch', async () => reply(201, { status: 'SENT', id: 'code-1' }));
});

afterEach(() => {
    service.close();
    mock.restoreAll();
    for (const [key, value] of Object.entries(savedEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

const reply = (status, json) => ({
    ok: status >= 200 && status < 300,
    status,
    text: async () => typeof json === 'string' ? json : JSON.stringify(json),
});

async function envelope(overrides = {}, delivery = baseDelivery) {
    const encryptedDeliveryContext = await new CompactEncrypt(Buffer.from(JSON.stringify(delivery)))
        .setProtectedHeader({ alg: 'RSA-OAEP-256', enc: 'A256GCM', kid: 'kid' })
        .encrypt(publicKey);
    return {
        type: 'microsoft.mfa.otpDeliver.v1', channel: 1, mode: 1, ttlSeconds: 60,
        correlationId: 'correlation-id', encryptedDeliveryContext, ...overrides,
    };
}

async function invoke(body) {
    records = [];
    const capture = (value) => records.push(JSON.parse(value));
    const result = await handler({
        headers: { get: () => null },
        text: async () => JSON.stringify(body),
    }, { invocationId: 'inv', log: capture, warn: capture, error: capture });
    // Neither logs nor the response may carry the number, code, message or secret.
    const everything = JSON.stringify([records, result]);
    assert.doesNotMatch(everything, /15145550142|012345|Votre code|PRIVATE|SECRET-DETAIL/);
    return result;
}

test('selectProvider finds honkio and it is an apiKey provider with the fixed secret name', () => {
    const p = providers.selectProvider(' HonkIO ');
    assert.equal(p.name, 'honkio');
    assert.equal(p.authenticationMode, 'apiKey');
    assert.deepEqual({ ...p.credentialSpec }, { mode: 'apiKey', keyVaultSecretName: 'honkio-api-key' });
});

test('SMS request carries the bearer key, locale and the message byte for byte', async () => {
    const result = await invoke(await envelope());
    assert.equal(result.status, 200);
    assert.equal(result.jsonBody.providerStatus, 'accepted');
    assert.equal(getSecret.mock.calls[0].arguments[0], 'honkio-api-key');
    const [url, init] = fetchMock.mock.calls[0].arguments;
    assert.equal(url, ENDPOINT);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Bearer PRIVATE-API-KEY');
    assert.equal(init.headers['Accept-Language'], 'fr-CA');
    assert.equal(init.headers['Content-Type'], 'application/json');
    assert.equal(Object.keys(init.headers).some((k) => /idempotency/i.test(k)), false);
    assert.deepEqual(JSON.parse(init.body), { to: '+15145550142', body: 'Votre code est 012345.' });
    assert.equal(JSON.parse(init.body).body, baseDelivery.message);
});

test('a missing or unsafe locale sends no Accept-Language', async () => {
    for (const locale of [undefined, 'bad locale\r\nX: y']) {
        const { locale: _drop, ...rest } = baseDelivery;
        await invoke(await envelope({}, locale === undefined ? rest : { ...rest, locale }));
        const init = fetchMock.mock.calls.at(-1).arguments[1];
        assert.equal(init.headers['Accept-Language'], undefined);
    }
});

test('voice is refused locally with no HTTP call', async () => {
    const result = await invoke(await envelope({ channel: 2 }));
    assert.equal(result.status, 502);
    assert.equal(fetchMock.mock.callCount(), 0);
});

for (const status of ['QUEUED', 'SENT', 'DELIVERED']) {
    test(`201 ${status} is accepted`, async () => {
        fetchMock.mock.mockImplementation(async () => reply(201, { id: 'i', status }));
        const result = await invoke(await envelope());
        assert.equal(result.status, 200);
        assert.equal(result.jsonBody.nonce, baseDelivery.nonce);
    });
}

test('201 with an unknown status, a missing status or malformed JSON is a 502', async () => {
    for (const payload of [{ id: 'i', status: 'FAILED' }, { id: 'i' }, '<html>PRIVATE', '[]']) {
        fetchMock.mock.mockImplementation(async () => reply(201, payload));
        const result = await invoke(await envelope());
        assert.equal(result.status, 502);
        assert.equal(result.jsonBody.nonce, undefined);
    }
});

for (const [code, http] of [
    ['OPT_OUT_BLOCKED', 451], ['NON_CANADIAN_NUMBER', 422], ['NOT_A_MOBILE_NUMBER', 422],
    ['UNDELIVERABLE_NUMBER', 422], ['RESERVED_DESTINATION', 422], ['SENDING_PAUSED', 403],
    ['ALLOW_LIST_BLOCKED', 403], ['DENY_LIST_BLOCKED', 403],
]) {
    test(`refusal ${code} (HTTP ${http}) is a block, 422`, async () => {
        fetchMock.mock.mockImplementation(async () => reply(http, {
            code, message: 'SECRET-DETAIL', messageEn: 'SECRET-DETAIL', messageFr: 'SECRET-DETAIL',
            statusCode: http, details: {},
        }));
        const result = await invoke(await envelope());
        assert.equal(result.status, 422);
        assert.equal(result.jsonBody.error, 'provider_blocked');
        assert.equal(result.jsonBody.nonce, undefined);
    });
}

test('an explicit block code wins over a 429 or 5xx status and logs provider_blocked', async () => {
    for (const http of [429, 500, 502, 503]) {
        fetchMock.mock.mockImplementation(async () => reply(http, { code: 'SENDING_PAUSED', statusCode: http }));
        const result = await invoke(await envelope());
        assert.equal(result.status, 422, `HTTP ${http}`);
        assert.equal(result.jsonBody.error, 'provider_blocked');
        assert.ok(records.some((r) => JSON.stringify(r).includes('provider_blocked')));
        assert.equal(records.some((r) => JSON.stringify(r).includes('provider_http_error')), false);
    }
});

test('setup faults NO_SENDING_NUMBER and CODE_MESSAGE_INVALID are not blocks: 400 provider_http_error', async () => {
    for (const code of ['NO_SENDING_NUMBER', 'CODE_MESSAGE_INVALID']) {
        fetchMock.mock.mockImplementation(async () => reply(422, {
            code, message: 'SECRET-DETAIL', statusCode: 422, details: {},
        }));
        const result = await invoke(await envelope());
        assert.equal(result.status, 400, code);
        assert.equal(result.jsonBody.error, 'provider_delivery_failed');
        assert.equal(result.jsonBody.nonce, undefined);
        const processed = records.find((r) => r.eventName === 'provider_response_processed');
        assert.equal(processed.failureReason, 'provider_http_error', code);
        assert.equal(processed.providerOutcome, 'Fail', code);
        assert.equal(records.some((r) => JSON.stringify(r).includes('provider_blocked')), false, code);
    }
});

test('CARRIER_TIMEOUT (HTTP 503, may have been sent) is a 504', async () => {
    fetchMock.mock.mockImplementation(async () => reply(503, { code: 'CARRIER_TIMEOUT', statusCode: 503 }));
    const result = await invoke(await envelope());
    assert.equal(result.status, 504);
    assert.equal(result.jsonBody.error, 'provider_delivery_failed');
    const processed = records.find((r) => r.eventName === 'provider_response_processed');
    assert.equal(processed.httpStatus, 504);
    assert.equal(processed.providerHttpStatus, 503);
    assert.equal(processed.failureReason, 'provider_http_error');
});

test('a 2xx with an accepted status but no usable id is a 502 missing_provider_message_id', async () => {
    for (const payload of [{ status: 'SENT' }, { status: 'SENT', id: '' }, { status: 'SENT', id: '  ' },
        { status: 'SENT', id: 42 }, { status: 'DELIVERED', mode: 'TEST', id: null }]) {
        fetchMock.mock.mockImplementation(async () => reply(201, payload));
        const result = await invoke(await envelope());
        assert.equal(result.status, 502, JSON.stringify(payload));
        assert.equal(result.jsonBody.nonce, undefined);
        const processed = records.find((r) => r.eventName === 'provider_response_processed');
        assert.equal(processed.failureReason, 'missing_provider_message_id');
        assert.equal(processed.providerOutcome, 'Fail');
    }
});

test('a live key reply logs the HonkIO status and the message id', async () => {
    fetchMock.mock.mockImplementation(async () => reply(201, { id: 'code-1', status: 'SENT', mode: 'LIVE' }));
    assert.equal((await invoke(await envelope())).status, 200);
    const processed = records.find((r) => r.eventName === 'provider_response_processed');
    assert.equal(processed.providerStatus, 'SENT');
    assert.equal(processed.providerMessageId, 'code-1');
    assert.equal(processed.failureReason, null);
});

test('a test key reply (mode TEST) is accepted but logged as providerStatus TEST_MODE', async () => {
    for (const mode of ['TEST', 'test']) {
        fetchMock.mock.mockImplementation(async () => reply(201, { id: 'code-2', status: 'DELIVERED', mode }));
        const result = await invoke(await envelope());
        assert.equal(result.status, 200, mode);
        assert.equal(result.jsonBody.providerStatus, 'accepted');
        assert.equal(result.jsonBody.nonce, baseDelivery.nonce);
        const processed = records.find((r) => r.eventName === 'provider_response_processed');
        assert.equal(processed.providerStatus, 'TEST_MODE', mode);
        assert.equal(processed.providerOutcome, 'Continue');
        assert.equal(processed.providerMessageId, 'code-2');
        assert.equal(processed.httpStatus, 200);
    }
});

test('CARRIER_THROTTLED (HTTP 503) is throttling, 429', async () => {
    for (const http of [503, 429]) {
        fetchMock.mock.mockImplementation(async () => reply(http, { code: 'CARRIER_THROTTLED', statusCode: http }));
        assert.equal((await invoke(await envelope())).status, 429, `HTTP ${http}`);
    }
});

test('success status is case-insensitive', async () => {
    for (const status of ['sent', 'Queued', 'delivered']) {
        fetchMock.mock.mockImplementation(async () => reply(201, { id: 'i', status }));
        assert.equal((await invoke(await envelope())).status, 200, status);
    }
});

test('429 is throttling', async () => {
    fetchMock.mock.mockImplementation(async () => reply(429, { code: 'RATE_LIMITED', statusCode: 429 }));
    assert.equal((await invoke(await envelope())).status, 429);
});

test('other 4xx, including 401 and 403 without a block code, are 400', async () => {
    for (const [http, code] of [[401, 'UNAUTHORIZED'], [403, 'FORBIDDEN'], [400, 'VALIDATION_ERROR'],
        [422, 'SOMETHING_ELSE'], [404, 'NOT_FOUND'], [402, 'INSUFFICIENT_BALANCE']]) {
        fetchMock.mock.mockImplementation(async () => reply(http, { code, statusCode: http }));
        const result = await invoke(await envelope());
        assert.equal(result.status, 400, `${http} ${code}`);
        assert.equal(result.jsonBody.error, 'provider_delivery_failed');
    }
});

test('5xx, non-JSON errors and network failures are 502', async () => {
    for (const impl of [
        async () => reply(500, { code: 'INTERNAL' }),
        async () => reply(503, { code: 'SERVICE_UNAVAILABLE' }),
        async () => reply(502, '<html>gateway'),
        async () => { throw new Error('PRIVATE-NETWORK'); },
    ]) {
        fetchMock.mock.mockImplementation(impl);
        assert.equal((await invoke(await envelope())).status, 502);
    }
});

test('a hung provider is a 504', async () => {
    process.env.EPP_PROVIDER_TIMEOUT_MS = '1';
    fetchMock.mock.mockImplementation(async (_url, { signal }) => ({
        ok: true,
        status: 201,
        text: () => new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(new Error('PRIVATE-TIMEOUT')), { once: true });
        }),
    }));
    assert.equal((await invoke(await envelope())).status, 504);
});

test('a missing Key Vault secret is a 502 with no provider HTTP call', async () => {
    getSecret.mock.mockImplementation(async () => { throw new Error('SecretNotFound PRIVATE'); });
    const result = await invoke(await envelope());
    assert.equal(result.status, 502);
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('evaluation mode reads no secret and makes no HTTP call', async () => {
    const result = await invoke(await envelope({ mode: 2 }));
    assert.equal(result.status, 200);
    assert.equal(getSecret.mock.callCount(), 0);
    assert.equal(fetchMock.mock.callCount(), 0);
});

test('the secret never appears in logs or the response across success and failure', async () => {
    for (const impl of [
        async () => reply(201, { status: 'SENT', id: 'x' }),
        async () => reply(451, { code: 'OPT_OUT_BLOCKED' }),
        async () => reply(500, { code: 'INTERNAL' }),
    ]) {
        fetchMock.mock.mockImplementation(impl);
        await invoke(await envelope()); // invoke() asserts nothing sensitive leaked
    }
});
