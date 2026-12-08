'use strict';

const honkio = require('./honkio');
const infobip = require('./infobip');
const soprano = require('./soprano');
const telesign = require('./telesign');

function selectProvider(name) {
    switch (String(name || '').trim().toLowerCase()) {
        case 'honkio': return honkio;
        case 'infobip': return infobip;
        case 'soprano': return soprano;
        case 'telesign': return telesign;
        default: return null;
    }
}

module.exports = { selectProvider, honkio, infobip, soprano, telesign };
