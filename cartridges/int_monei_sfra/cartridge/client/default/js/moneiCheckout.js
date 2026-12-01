const $ = window.jQuery;

$(() => {
    const options = document.querySelector('.payment-options');
    if (!options) return;
    const firstMoneiTab = options.querySelector('[data-method-id^="MONEI_"]');
    if (!options.querySelector('.nav-link.active') && firstMoneiTab) {
        const link = firstMoneiTab.querySelector('.nav-link');
        $(link).tab('show');
        $(options.closest('.payment-information')).data('payment-method-id', firstMoneiTab.dataset.methodId);
    }

    $('body').on('checkout:updateCheckoutView', (_event, { order }) => {
        const payment = order.billing.payment?.selectedPaymentInstruments?.[0];
        if (!payment?.paymentMethod.startsWith('MONEI_')) return;

        const method = order.billing.payment.applicablePaymentMethods?.find(({ ID }) => ID === payment.paymentMethod);
        if (method) {
            // SFRA's synchronous handler renders card details for every method.
            queueMicrotask(() => $('.payment-details').text(method.name));
        }
    });
});
