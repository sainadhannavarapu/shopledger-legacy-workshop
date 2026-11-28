const assert = require('node:assert/strict');
const { test } = require('node:test');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billOrder(items, coupon) {
  const db = { nextOrderId: 1001, orders: [] };
  const billed = pricing.computeTotals(items, coupon);
  const order = orders.add(db, { ...billed, items, coupon, date: '2026-01-01' });
  return { order, billed, printed: invoice.computeInvoiceFigures(order) };
}

test('invoice matches the billed total and discounted GST for a mixed-slab order', () => {
  const { order, printed } = billOrder([
    { name: 'Rice', hsn: '1006', price: 100, qty: 1 },
    { name: 'Ghee', hsn: '0405', price: 100, qty: 1 },
    { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
  ], 'FLAT50');

  assert.equal(order.total, 279.17);
  assert.equal(printed.total, order.total);
  assert.equal(printed.tax, order.tax);
  assert.deepEqual([printed.cgst, printed.sgst], [14.59, 14.58]);
  assert.deepEqual(printed.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]),
    [[5, 4.17], [12, 10], [18, 15]]);

  const html = invoice.render(order);
  assert.match(html, /Total GST\)<\/td><td class="r">₹29\.17/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹279\.17/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('invoice agrees with checkout for an undiscounted default-rate item', () => {
  const { order, billed, printed } = billOrder([{ name: 'Tea', price: 50, qty: 2 }]);

  assert.equal(billed.total, 118);
  assert.deepEqual(printed, {
    subtotal: 100, discount: 0, tax: 18, cgst: 9, sgst: 9, total: 118,
    rows: [{ name: 'Tea', sku: '-', hsn: '-', qty: 2, price: 50,
      gstPercent: 18, line: 100, lineTax: 18 }]
  });
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice prints the checkout GST rate and amount for each HSN slab', () => {
  const { order, billed, printed } = billOrder([
    { name: 'Rice', hsn: '1006', price: 50, qty: 2 },
    { name: 'Ghee', hsn: '0405', price: 100, qty: 1 },
    { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
  ]);

  assert.deepEqual(billed.lines.map(({ gstPercent, tax }) => [gstPercent, tax]),
    [[5, 5], [12, 12], [18, 18]]);
  assert.deepEqual([order.tax, billed.cgst, billed.sgst, order.total], [35, 17.5, 17.5, 335]);
  assert.deepEqual(printed.rows.map(({ hsn, gstPercent, lineTax }) => [hsn, gstPercent, lineTax]),
    [['1006', 5, 5], ['0405', 12, 12], ['0902', 18, 18]]);
  assert.deepEqual([printed.tax, printed.cgst, printed.sgst, printed.total], [35, 17.5, 17.5, 335]);

  const html = invoice.render(order);
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹35\.00/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹335\.00/);
});

test('invoice uses the capped percentage discount and GST charged at checkout', () => {
  const { order, printed } = billOrder([{ name: 'Tea', price: 2000, qty: 1 }], 'SAVE10');

  assert.deepEqual([order.discount, order.tax, order.total], [150, 333, 2183]);
  assert.deepEqual([printed.discount, printed.tax, printed.total], [150, 333, 2183]);
});

test('invoice uses discounted line GST for a flat coupon', () => {
  const { order, billed, printed } = billOrder([
    { name: 'Tea', price: 200, qty: 1 },
    { name: 'Coffee', price: 100, qty: 1 }
  ], 'FLAT50');

  assert.deepEqual(billed.lines.map(({ discount, tax }) => [discount, tax]),
    [[33.33, 30], [16.67, 15]]);
  assert.deepEqual([order.discount, order.tax, order.total], [50, 45, 295]);
  assert.deepEqual(printed.rows.map(({ lineTax }) => lineTax), [30, 15]);
  assert.deepEqual([printed.discount, printed.tax, printed.total], [50, 45, 295]);
});

test('invoice totals include each rounded line GST amount', () => {
  const { order, billed, printed } = billOrder([
    { name: 'Tea', price: 0.03, qty: 1 },
    { name: 'Coffee', price: 0.03, qty: 1 }
  ]);

  assert.deepEqual(printed.rows.map(({ lineTax }) => lineTax), [0.01, 0.01]);
  assert.deepEqual([order.tax, billed.cgst, billed.sgst, order.total], [0.02, 0.01, 0.01, 0.08]);
  assert.deepEqual([printed.tax, printed.cgst, printed.sgst, printed.total], [0.02, 0.01, 0.01, 0.08]);
});

test('invoice accepts percentage-point, decimal, and zero GST rates', () => {
  const { billed, printed } = billOrder([
    { name: 'Percentage rate', price: 100, qty: 1, gstRate: 5 },
    { name: 'Decimal rate', price: 100, qty: 1, gstRate: 0.05 },
    { name: 'Zero rate', price: 100, qty: 1, gstRate: 0 }
  ]);

  assert.deepEqual(billed.lines.map(({ gstPercent, tax }) => [gstPercent, tax]),
    [[5, 5], [5, 5], [0, 0]]);
  assert.deepEqual(printed.rows.map(({ gstPercent, lineTax }) => [gstPercent, lineTax]),
    [[5, 5], [5, 5], [0, 0]]);
});

test('invoice reconstructs line GST with the recorded discount after a coupon expires', () => {
  const order = {
    id: 1001,
    items: [{ name: 'Tea', price: 1000, qty: 1 }],
    coupon: 'DIWALI20',
    subtotal: 1000,
    discount: 200,
    tax: 144,
    total: 944
  };
  const printed = invoice.computeInvoiceFigures(order);

  assert.equal(printed.rows[0].lineTax, 144);
  assert.equal(printed.tax, 144);
  assert.equal(printed.total, 944);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('invoice flags reconstructed line GST that differs from the recorded tax', () => {
  const order = {
    id: 1001,
    items: [{ name: 'Tea', price: 100, qty: 1 }],
    tax: 12,
    total: 112
  };

  assert.match(invoice.render(order), /Reconstructed line GST \(₹18\.00\) differs from recorded GST \(₹12\.00\)/);
  assert.equal(reports.getGstReconciliation({ orders: [order] }).mismatchCount, 1);
});

test('invoice flags a recorded total that differs from the invoice summary', () => {
  const order = {
    id: 1001,
    items: [{ name: 'Tea', price: 100, qty: 1 }],
    subtotal: 100,
    discount: 0,
    tax: 18,
    total: 120
  };
  const html = invoice.render(order);

  assert.match(html, /Invoice Total<\/td><td class="r">₹120\.00/);
  assert.match(html, /Invoice summary \(₹118\.00\) differs from recorded total \(₹120\.00\)/);
  assert.match(html, /Reconstructed invoice total \(₹118\.00\) differs from recorded total \(₹120\.00\)/);
  assert.match(invoice.render({ ...order, subtotal: 102 }),
    /Reconstructed invoice total \(₹118\.00\) differs from recorded total \(₹120\.00\)/);
});
