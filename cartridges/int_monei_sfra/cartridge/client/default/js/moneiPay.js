const form = document.getElementById('monei-onsite');
const { moneiPaymentId, moneiMethod, moneiLanguage, moneiTransactionType, moneiReturnUrl } = form.dataset;
const errorBox = document.getElementById('monei-onsite-error');
const loadError = document.getElementById('monei-load-error');
const sdk = window.monei;
let confirming = false;

function showError(error) {
    errorBox.textContent = error?.message || error || '';
}

function confirm(params) {
    if (confirming) return;
    confirming = true;
    const leave = () => window.location.assign(moneiReturnUrl);
    // Return reads the authoritative payment status even when the SDK rejects.
    Promise.resolve().then(() => sdk.confirmPayment({ paymentId: moneiPaymentId, ...params })).then(leave, leave);
}

function mountCard(props) {
    const cardholder = document.getElementById('monei-cardholder-name');
    const box = document.getElementById('monei-card-input');
    const button = form.querySelector('button[type="submit"]');
    const card = sdk.CardInput({
        ...props,
        onLoad: () => { button.disabled = false; },
        onChange: ({ error }) => showError(error),
        onFocus: () => box.classList.add('monei-card-input-focus'),
        onBlur: () => box.classList.remove('monei-card-input-focus'),
    });
    card.render(box);

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (button.disabled) return;
        button.disabled = true;
        try {
            const { token, error } = await card.submit();
            if (token) {
                confirm({ paymentToken: token, paymentMethod: { card: { cardholderName: cardholder.value.trim() } } });
                return;
            }
            showError(error);
        } catch (error) {
            showError(error);
        }
        button.disabled = false;
    });
}

try {
    const props = { paymentId: moneiPaymentId, language: moneiLanguage, onError: showError };
    if (moneiMethod === 'MONEI_CARD') {
        mountCard(props);
    } else {
        const components = { MONEI_BIZUM: sdk.Bizum, MONEI_PAYPAL: sdk.PayPal, MONEI_WALLET: sdk.PaymentRequest };
        if (moneiMethod === 'MONEI_PAYPAL') props.transactionType = moneiTransactionType;
        props.onSubmit = ({ token, error }) => token ? confirm({ paymentToken: token }) : showError(error);
        // The PayPal SDK uses window['monei-paypal'], which an element ID would shadow.
        components[moneiMethod](props).render('#monei-component');
    }
} catch {
    loadError.hidden = false;
}
