'use strict';

/* eslint no-unused-vars: ["error", { "caughtErrors": "none" }] -- SFCC 22.7 requires a catch binding. */

const Encoding = require('dw/crypto/Encoding');
const Mac = require('dw/crypto/Mac');
const Bytes = require('dw/util/Bytes');
const config = require('./config');

function matchesDigest(expected, candidate) {
    if (candidate.length !== expected.length) return false;

    let difference = 0;
    for (let i = 0; i < expected.length; i++) {
        difference |= expected.charCodeAt(i) ^ candidate.charCodeAt(i);
    }
    return difference === 0;
}

function verify(rawBody, header, credentials) {
    if (typeof rawBody !== 'string' || typeof header !== 'string' || !credentials) return { ok: false };

    try {
        const { apiKey, signingSecret } = credentials;
        const connect = config.isConnectKey(apiKey);
        if (!connect && (typeof apiKey !== 'string' || !apiKey.startsWith('pk_'))) return { ok: false };

        const secret = connect ? signingSecret : apiKey;
        if (typeof secret !== 'string' || !secret) return { ok: false };

        let timestamp;
        let v1;
        const v2 = [];
        for (const element of header.split(',')) {
            const separator = element.indexOf('=');
            if (separator === -1) return { ok: false };

            const name = element.slice(0, separator);
            const value = element.slice(separator + 1);
            if (name === 't') timestamp = value;
            else if (name === 'v1') v1 = value;
            else if (name === 'v2') v2.push(value);
        }

        const candidates = connect ? v2 : (v1 ? [v1] : []);
        if (!timestamp || !candidates.length) return { ok: false };

        const mac = new Mac(Mac.HMAC_SHA_256);
        const digest = mac.digest(new Bytes(`${timestamp}.${rawBody}`, 'UTF-8'), new Bytes(secret, 'UTF-8'));
        const expected = Encoding.toHex(digest).toLowerCase();
        return { ok: candidates.some((candidate) => matchesDigest(expected, candidate)) };
    } catch (error) {
        return { ok: false };
    }
}

module.exports = { verify };
