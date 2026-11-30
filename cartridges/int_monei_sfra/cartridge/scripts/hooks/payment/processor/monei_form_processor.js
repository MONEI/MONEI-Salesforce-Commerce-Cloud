'use strict';

function processForm(req, paymentForm, viewData) {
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
