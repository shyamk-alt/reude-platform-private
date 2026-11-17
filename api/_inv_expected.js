'use strict';
// The correct values of the 7 TEST invoices (read by hand from the invoice images; all are marked TEST DATA, GSTINs are made up).
// Used only by the accuracy self-test (GET /api/invoice?selftest=...). The wrong-total invoice is stored AS PRINTED (5,674.90).
const L = (description, qty, rate, amount, gstPct, tax) => ({ description, qty, rate, amount, gstPct, tax });
const B = { name: 'REUDE Technologies Private Limited', gstin: '33PQRST5678K1Z9' };
const mouser = { vendor: { name: 'Mouser Electronics India Pvt Ltd', gstin: '33ABCDE1234F1Z7', address: '12 Sample Street, Chennai 600001 [TEST DATA]', phone: '+91 44 0000 0000', email: 'sales@mouser-test.example', website: 'https://www.mouser-test.example' }, buyer: B, invoiceNo: 'MOUSER-IN-26-1042', invoiceDate: '2026-11-03', dueDate: '2026-12-03', poRef: '91249820',
  items: [L('STM32F407VGT6 ARM Cortex-M4 1024kB Flash MCU', 2, 1242.09, 2484.18, 18, 447.15), L('LM76003 3.5V-60V 3.5A switching regulator', 2, 505.04, 1010.08, 18, 181.81), L('CAN transceiver IC', 5, 112.75, 563.75, 18, 101.48)], subtotal: 4058.01, totalTax: 730.44, grandTotal: 4788.45 };
const none = { name: null, gstin: null, address: null, phone: null, email: null, website: null };
const robuMany = [
  ['YXC - YSX321SL 25MHZ 10PF 10PPM 4pins SMD/SM', 4, 20.00, 80.00, 18, 14.40], ['X32258MOB4SI-YXC Crystal Oscillators-8MHz Su', 4, 22.00, 88.00, 18, 15.84], ['WIZnet W5500', 3, 241.00, 723.00, 18, 130.14],
  ['LM76003RNPR-Texas Instruments-Step-down type', 3, 256.00, 768.00, 18, 138.24], ['TLV9062IDR-Texas Instruments-Dual 0.5pA 55V/', 9, 16.99, 152.91, 12, 18.35], ['HX711 24-Bit Dual Channel Load Cell Amplifie', 9, 42.00, 378.00, 18, 68.04],
  ['TLV75533PDBVR-Texas Instruments-500mA 52dB@(', 4, 44.00, 176.00, 5, 8.80], ['USBLC6-2SC6-MS-MSKSEMI-4.5A 15V 150W 6V 5V S', 4, 8.00, 32.00, 18, 5.76], ['STM32F407VGT6-Stmicroelectronics-ARM MCU, Et', 2, 658.00, 1316.00, 18, 236.88],
  ['TCC0402X7R472K500AT-CCTC-SMT ceramic capacit', 30, 0.37, 11.10, 12, 1.33], ['0603X106M160NT-FH -16V 10uF X5R±20% 0603 Mul', 40, 1.60, 64.00, 18, 11.52], ['GRM188C71E225KE11D-Murata Electronics-25V 2.', 10, 2.30, 23.00, 18, 4.14],
  ['GRM1885C1H180GA01D-Murata-Cap Ceramic 18pF 5', 40, 0.35, 14.00, 18, 2.52], ['GRM188R72A103KA01D-Murata Electronics-100V 1', 30, 0.77, 23.10, 5, 1.16], ['GCJ188R71H223KA01D-Murata Electronics-50V 22', 20, 1.91, 38.20, 12, 4.58],
  ['GCM188R72A682KA37D-Murata Electronics-100V 6', 30, 0.72, 21.60, 18, 3.89], ['GRM319R61H475KA12D-Murata Electronics-50V 4.', 10, 4.50, 45.00, 18, 8.10], ['1206B474K101NT-FH -100V 470nF X7R±10% 1206 M', 20, 1.63, 32.60, 18, 5.87],
  ['CS1608X7R474K250NRB-SAMWHA-25V 470nF X7R 060', 50, 0.20, 10.00, 18, 1.80], ['GCM21BR71E105KA56K-Murata Electronics-25V 1u', 10, 2.11, 21.10, 12, 2.53], ['TCC0603COG120G500CT-CCTC-SMT ceramic capacit', 50, 0.37, 18.50, 5, 0.93],
  ['GRM31CR61E476ME44L-Murata-25V 47uF X5R ±20%', 4, 33.00, 132.00, 18, 23.76], ['BAT54S-7-F-Diodes Incorporated-30V 1 Pair Se', 20, 4.90, 98.00, 18, 17.64], ['BZT52C15-Slkor-Independent Type 13.8V~15.6V', 10, 1.26, 12.60, 18, 2.27],
].map((r) => L(...r));

module.exports = {
  clean: { file: 'invoice_clean.png', mime: 'image/png', expect: mouser, behaviour: { block: [], warn: [] }, note: 'Mouser: no problems expected' },
  duplicate: { file: 'invoice_duplicate.png', mime: 'image/png', expect: mouser, behaviour: { block: [], warn: [] }, note: 'Same invoice as "clean" (copy). Duplicate is caught by the platform after "clean" is confirmed (same vendor + number).' },
  many_items: { file: 'invoice_many_items.png', mime: 'image/png', behaviour: { block: [], warn: [] }, note: '24 item lines',
    expect: { vendor: { name: 'Robu India Pvt Ltd', gstin: '27AAPFU0939F1ZV', address: '5 Test Road, Pune 411001 [TEST DATA]', phone: '+91 20 0000 0000', email: 'orders@robu-test.example', website: 'https://robu-test.example' }, buyer: B, invoiceNo: 'INV2627/128001', invoiceDate: '2026-11-04', dueDate: '2026-11-19', poRef: null, items: robuMany, subtotal: 4278.71, totalTax: 728.49, grandTotal: 5007.20 } },
  photo: { file: 'invoice_photo.jpg', mime: 'image/jpeg', behaviour: { block: [], warn: [] }, note: 'Skewed, blurred phone photo',
    expect: { vendor: { name: 'Robu.in', gstin: '27AAPFU0939F1ZV', address: null, phone: null, email: null, website: null }, buyer: B, invoiceNo: 'INV2627/128014', invoiceDate: '2026-11-05', dueDate: null, poRef: null,
      items: [L('HX711 24-bit load cell amplifier', 3, 42.00, 126.00, 18, 22.68), L('WIZnet W5500 ethernet module', 2, 241.00, 482.00, 18, 86.76), L('TLV9062IDR dual op-amp', 6, 16.99, 101.94, 18, 18.35)], subtotal: 709.94, totalTax: 127.79, grandTotal: 837.73 } },
  unknown_vendor: { file: 'invoice_unknown_vendor.png', mime: 'image/png', behaviour: { block: [], warn: [] }, note: 'Vendor not in the platform list (checked in the app, not here)',
    expect: { vendor: { name: 'Quantum Gadgets Pvt Ltd', gstin: '33UVWXY9876Z1Z8', address: '88 Imaginary Lane, Coimbatore 641001 [TEST DATA]', phone: '+91 422 000 0000', email: 'hello@quantum-test.example', website: 'https://quantum-test.example' }, buyer: B, invoiceNo: 'QG/26/0099', invoiceDate: '2026-11-05', dueDate: '2026-12-05', poRef: null,
      items: [L('Brushless motor mount bracket 40mm aluminium', 4, 380.00, 1520.00, 18, 273.60), L('M6 hex nut stainless steel A2 (pack of 50)', 2, 145.00, 290.00, 18, 52.20)], subtotal: 1810.00, totalTax: 325.80, grandTotal: 2135.80 } },
  bad_gstin: { file: 'invoice_badgstin.png', mime: 'image/png', behaviour: { block: ['GSTIN_CHECK'], warn: [] }, note: 'Vendor GSTIN has a wrong check character (Z7 instead of ZV): must be blocked',
    expect: { vendor: { name: 'Robu.in', gstin: '27AAPFU0939F1Z7', address: null, phone: null, email: null, website: null }, buyer: B, invoiceNo: 'INV2627/128020', invoiceDate: '2026-11-05', dueDate: null, poRef: null,
      items: [L('HX711 24-bit load cell amplifier', 3, 42.00, 126.00, 18, 22.68), L('WIZnet W5500 ethernet module', 2, 241.00, 482.00, 18, 86.76)], subtotal: 608.00, totalTax: 109.44, grandTotal: 717.44 } },
  wrong_totals: { file: 'invoice_wrong_totals.png', mime: 'image/png', behaviour: { block: ['GRAND_TOTAL'], warn: [] }, note: 'Printed grand total 5,674.90 but subtotal + tax = 5,764.90 (Rs 90.00 difference): must be blocked',
    expect: { vendor: { name: 'element14 India Pvt Ltd', gstin: '29LMNOP4321Q1Z0', address: null, phone: null, email: null, website: null }, buyer: B, invoiceNo: 'E14-26-77310', invoiceDate: '2026-11-02', dueDate: null, poRef: '1092835',
      items: [L('Current sensor LEM HO 150S-1106', 2, 2274.50, 4549.00, 18, 818.82), L('RPM sensor QRD1114 reflective optical', 3, 112.17, 336.51, 18, 60.57)], subtotal: 4885.51, totalTax: 879.39, grandTotal: 5674.90 } },
  clean_pdf: { file: 'invoice_clean.pdf', mime: 'application/pdf', expect: mouser, behaviour: { block: [], warn: [] }, note: 'Same Mouser invoice as a PDF (tests PDF reading)' },
};
