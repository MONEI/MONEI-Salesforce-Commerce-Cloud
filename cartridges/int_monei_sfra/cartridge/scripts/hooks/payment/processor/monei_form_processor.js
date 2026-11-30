'use strict';

const Resource = require('dw/web/Resource');

function processForm(req, paymentForm, viewData) {
    const { value, htmlName } = paymentForm.paymentMethod;
    if (value !== req.form.moneiMethod) {
        return { error: true, serverErrors: [Resource.msg('error.payment.not.valid', 'checkout', null)] };
    }

    viewData.paymentMethod = { value, htmlName };
    viewData.paymentInformation = {
        moneiMethod: req.form.moneiMethod,
        moneiSavedCardUUID: req.form.moneiSavedCardUUID,
        moneiSaveCard: req.form.moneiSaveCard === 'on' || req.form.moneiSaveCard === 'true',
    };
    return { error: false, viewData };
}

// Handle has already saved the MONEI choices on the basket instrument.
function savePaymentInformation() {}

module.exports = { processForm, savePaymentInformation };
