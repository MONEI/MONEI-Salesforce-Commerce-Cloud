const { randomUUID } = require('node:crypto');
const Basket = require('./Basket');

class Order extends Basket {
  static ORDER_STATUS_CREATED = 0;
  static ORDER_STATUS_NEW = 3;
  static ORDER_STATUS_OPEN = 4;
  static ORDER_STATUS_COMPLETED = 5;
  static ORDER_STATUS_CANCELLED = 6;
  static ORDER_STATUS_REPLACED = 7;
  static ORDER_STATUS_FAILED = 8;
  static PAYMENT_STATUS_NOTPAID = 0;
  static PAYMENT_STATUS_PARTPAID = 1;
  static PAYMENT_STATUS_PAID = 2;
  static CONFIRMATION_STATUS_NOTCONFIRMED = 0;
  static CONFIRMATION_STATUS_CONFIRMED = 2;
  static EXPORT_STATUS_NOTEXPORTED = 0;
  static EXPORT_STATUS_READY = 2;

  constructor(orderNo, fields = {}) {
    super(fields);
    this.orderNo = String(orderNo);
    this.orderToken = fields.orderToken ?? randomUUID();
    this.creationDate = fields.creationDate ?? new Date();
    this.notes = [];
    this.setStatus(Order.ORDER_STATUS_CREATED);
    this.setPaymentStatus(Order.PAYMENT_STATUS_NOTPAID);
    this.setConfirmationStatus(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
    this.setExportStatus(Order.EXPORT_STATUS_NOTEXPORTED);
  }

  getOrderNo() { return this.orderNo; }
  getOrderToken() { return this.orderToken; }
  getStatus() { return this.status; }
  getPaymentStatus() { return this.paymentStatus; }
  getConfirmationStatus() { return this.confirmationStatus; }
  getExportStatus() { return this.exportStatus; }
  setStatus(value) { this.status = { value }; }
  setPaymentStatus(value) { this.paymentStatus = { value }; }
  setConfirmationStatus(value) { this.confirmationStatus = { value }; }
  setExportStatus(value) { this.exportStatus = { value }; }
  addNote(subject, text) { this.notes.push({ subject, text }); }
}

module.exports = Order;
