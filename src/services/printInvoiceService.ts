import { Expense, Language, Product, SaleInvoice, ShopSettings, StockInvoice } from '../types';
import {
  formatCount,
  formatDisplayDate,
  formatExpenseCategory,
  formatMoney,
  formatUnitLabel,
  getInvoiceProductSummary,
  roundStockQty,
  toBnDigits,
} from '../data/translations';
import {
  extractInvoiceItemDetails,
  findLinkedProductForItem,
  getColorStockQty,
  getMergedProductColors,
  getStockInvoiceCornerSkus,
  getStockItemColorEntries,
  parseProductDisplay,
} from '../utils/productDisplay';
import { formatExpenseDescription, formatExpenseTitle } from '../utils/cashVoucher';

export const PRINT_FALLBACK_EVENT = 'hn-print-blocked';

export interface PrintFallbackPayload {
  title: string;
  fileName: string;
  kind: 'sale' | 'stock' | 'daily-report' | 'cash-voucher' | 'labels';
  htmlBlobUrl: string;
  saleInvoice?: SaleInvoice;
  stockInvoice?: StockInvoice;
  shopSettings: ShopSettings;
  displayLang: Language;
  onDownloadPdf?: () => Promise<void> | void;
}

let activeCleanupFn: (() => void) | null = null;

export function clearActivePrintRoot(): void {
  if (activeCleanupFn) {
    activeCleanupFn();
    return;
  }
  const prevRoot = document.getElementById('hn-print-root');
  if (prevRoot && prevRoot.parentNode) {
    prevRoot.parentNode.removeChild(prevRoot);
  }
  document.body.classList.remove('hn-print-active');
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeImageUrl(url?: string): string {
  if (!url) return '';
  const trimmed = url.trim();
  if (/^(https?:|data:image\/|\/)/i.test(trimmed)) return escapeHtml(trimmed);
  return '';
}

function isRunningInIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function sanitizeFileName(raw: string): string {
  return (raw || 'invoice')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '') || 'invoice';
}

function buildStandalonePrintHtml(
  title: string,
  styles: string,
  bodyHtml: string,
  displayLang: Language
): string {
  const isEn = displayLang === 'en';
  const printBtnLabel = isEn ? 'Print (A4)' : 'প্রিন্ট করুন (A4)';
  const hintText = isEn
    ? 'If the print dialog did not open automatically, click Print or press Ctrl+P.'
    : 'প্রিন্ট উইন্ডো না খুললে ডানপাশের বাটনে ক্লিক করুন বা Ctrl+P চাপুন।';

  return `<!doctype html>
<html lang="${isEn ? 'en' : 'bn'}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Hind+Siliguri:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>
    html, body {
      margin: 0;
      padding: 0;
      background: #F4EEEE;
      font-family: 'Plus Jakarta Sans', 'Hind Siliguri', system-ui, -apple-system, sans-serif;
    }
    .hn-standalone-bar {
      position: sticky;
      top: 0;
      z-index: 100;
      background: #52050B;
      color: #FFFFFF;
      padding: 12px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      box-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
    }
    .hn-standalone-hint {
      font-size: 13px;
      font-weight: 600;
      opacity: 0.92;
    }
    .hn-standalone-print-btn {
      background: #FCD34D;
      color: #1F1214;
      border: 0;
      border-radius: 999px;
      padding: 9px 20px;
      font-size: 14px;
      font-weight: 800;
      cursor: pointer;
      white-space: nowrap;
    }
    .hn-standalone-print-btn:hover { background: #FDE68A; }
    #hn-print-root {
      display: block !important;
      padding: 20px 12px 36px;
    }
    @media print {
      html, body { background: #FFFFFF !important; margin: 0 !important; padding: 0 !important; }
      .hn-standalone-bar { display: none !important; }
      #hn-print-root { padding: 0 !important; margin: 0 !important; }
    }
    ${styles}
  </style>
</head>
<body>
  <div class="hn-standalone-bar">
    <span class="hn-standalone-hint">${escapeHtml(hintText)}</span>
    <button type="button" class="hn-standalone-print-btn" onclick="window.focus(); window.print();">${escapeHtml(printBtnLabel)}</button>
  </div>
  <div id="hn-print-root">
    <div class="hn-print-wrap">${bodyHtml}</div>
  </div>
  <script>
    window.addEventListener('load', function () {
      setTimeout(function () {
        try {
          window.focus();
          window.print();
        } catch (e) {}
      }, 250);
    });
  </script>
</body>
</html>`;
}

function dispatchFallback(
  title: string,
  styles: string,
  bodyHtml: string,
  meta: Omit<PrintFallbackPayload, 'title' | 'fileName' | 'htmlBlobUrl'>
): void {
  const standaloneHtml = buildStandalonePrintHtml(title, styles, bodyHtml, meta.displayLang);
  const blob = new Blob([standaloneHtml], { type: 'text/html;charset=utf-8' });
  const htmlBlobUrl = URL.createObjectURL(blob);
  const payload: PrintFallbackPayload = {
    ...meta,
    title,
    fileName: sanitizeFileName(title),
    htmlBlobUrl,
  };
  window.dispatchEvent(new CustomEvent<PrintFallbackPayload>(PRINT_FALLBACK_EVENT, { detail: payload }));
}

export function printHtmlDocument(
  title: string,
  styles: string,
  bodyHtml: string,
  meta: Omit<PrintFallbackPayload, 'title' | 'fileName' | 'htmlBlobUrl'>
): boolean {
  clearActivePrintRoot();

  const root = document.createElement('div');
  root.id = 'hn-print-root';

  const styleEl = document.createElement('style');
  styleEl.textContent = styles;

  const contentEl = document.createElement('div');
  contentEl.className = 'hn-print-wrap';
  contentEl.innerHTML = bodyHtml;

  root.appendChild(styleEl);
  root.appendChild(contentEl);
  document.body.appendChild(root);

  const prevTitle = document.title;
  if (title) document.title = title;
  document.body.classList.add('hn-print-active');

  let cleaned = false;
  let printEventFired = false;
  let safetyTimer = 0;
  let detectTimer = 0;

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    window.clearTimeout(safetyTimer);
    window.clearTimeout(detectTimer);
    document.body.classList.remove('hn-print-active');
    if (title) document.title = prevTitle;
    if (root.parentNode) root.parentNode.removeChild(root);
    window.removeEventListener('beforeprint', onBeforePrint);
    window.removeEventListener('afterprint', onAfterPrint);
    if (activeCleanupFn === cleanup) activeCleanupFn = null;
  };

  const onBeforePrint = () => {
    printEventFired = true;
  };

  const onAfterPrint = () => {
    printEventFired = true;
    cleanup();
  };

  activeCleanupFn = cleanup;
  window.addEventListener('beforeprint', onBeforePrint);
  window.addEventListener('afterprint', onAfterPrint);

  const inIframe = isRunningInIframe();
  let callThrew = false;
  const startMs = Date.now();

  try {
    // Call window.print() synchronously inside the user's click gesture
    window.focus();
    window.print();
  } catch {
    callThrew = true;
  }

  const elapsedMs = Date.now() - startMs;

  if (callThrew) {
    // Keep #hn-print-root active so Ctrl+P still prints the clean A4 sheet
    dispatchFallback(title, styles, bodyHtml, meta);
    return false;
  }

  // If inside an embedded iframe (like AI Studio Preview), browsers silently block window.print()
  // when the host iframe sandbox omits allow-modals. Detect that and show the fallback print sheet.
  if (inIframe && !printEventFired && elapsedMs < 50) {
    detectTimer = window.setTimeout(() => {
      const mediaPrinting =
        typeof window.matchMedia === 'function' && window.matchMedia('print').matches;
      if (!printEventFired && !mediaPrinting && !cleaned) {
        // Keep #hn-print-root mounted so Ctrl+P prints only the clean A4 sheet
        dispatchFallback(title, styles, bodyHtml, meta);
      }
    }, 220);
  } else {
    // Normal browser tab: clean up after afterprint, or generous safety timer when not printing
    safetyTimer = window.setTimeout(() => {
      const mediaPrinting =
        typeof window.matchMedia === 'function' && window.matchMedia('print').matches;
      if (!mediaPrinting) cleanup();
    }, 60000);
  }

  return true;
}

function buildBaseStyles(a4Mode: boolean): string {
  const maxW = a4Mode ? '794px' : '560px';
  return `
    @page { size: A4; margin: 10mm; }
    #hn-print-root, #hn-print-root * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    #hn-print-root .hn-print-wrap {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #1F1214;
      font-family: 'Plus Jakarta Sans', 'Hind Siliguri', 'Noto Sans Bengali', system-ui, -apple-system, sans-serif;
    }
    #hn-print-root .sheet {
      width: 100%;
      max-width: ${maxW};
      margin: 0 auto;
      border: 1px solid #E5D8D9;
      border-radius: 12px;
      overflow: hidden;
      background: #ffffff;
    }
    #hn-print-root .ribbon {
      background: #8C0D18;
      color: #ffffff;
      padding: 12px 20px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    #hn-print-root .brand { display: flex; align-items: center; gap: 10px; font-weight: 800; font-size: 16px; }
    #hn-print-root .brand-logo {
      width: 28px; height: 28px; border-radius: 6px; background: #ffffff; color: #8C0D18;
      display: inline-flex; align-items: center; justify-content: center; font-weight: 800; font-size: 13px; overflow: hidden;
    }
    #hn-print-root .brand-logo img { width: 100%; height: 100%; object-fit: cover; }
    #hn-print-root .badge {
      background: rgba(255,255,255,0.18);
      border-radius: 999px;
      padding: 4px 12px;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.02em;
    }
    #hn-print-root .body { padding: 22px 26px; }
    #hn-print-root .shop-row {
      display: flex; align-items: center; justify-content: space-between; gap: 16px;
      border-bottom: 1px solid #EFE3E4; padding-bottom: 14px; margin-bottom: 16px;
    }
    #hn-print-root .shop-left { display: flex; align-items: center; gap: 14px; }
    #hn-print-root .shop-avatar {
      width: 52px; height: 52px; border-radius: 12px; border: 1px solid #EFE3E4; background: #FCF9F9;
      display: flex; align-items: center; justify-content: center; overflow: hidden; flex-shrink: 0;
      font-weight: 800; color: #8C0D18; font-size: 18px;
    }
    #hn-print-root .shop-avatar img { width: 100%; height: 100%; object-fit: cover; }
    #hn-print-root .shop-name { font-size: 20px; font-weight: 800; margin: 0; color: #1F1214; }
    #hn-print-root .shop-meta { font-size: 12px; color: #4B393B; margin-top: 2px; }
    #hn-print-root .meta-grid {
      display: grid; grid-template-columns: 1fr 1fr;
      border: 1px solid #E5D8D9; border-radius: 10px; overflow: hidden; margin-bottom: 16px;
    }
    #hn-print-root .meta-cell { padding: 12px 14px; font-size: 12px; }
    #hn-print-root .meta-cell.left { background: #FCFAFA; border-right: 1px solid #E5D8D9; }
    #hn-print-root .meta-label { color: #7D6669; font-weight: 600; font-size: 11px; margin-bottom: 2px; }
    #hn-print-root .meta-title { font-size: 15px; font-weight: 800; color: #1F1214; }
    #hn-print-root .inv-no { font-weight: 800; color: #8C0D18; font-size: 13px; }
    #hn-print-root .pill {
      display: inline-block; margin-top: 4px; padding: 2px 10px; border-radius: 999px;
      background: #FDF0F1; border: 1px solid #EED3D5; color: #8C0D18; font-size: 10px; font-weight: 700;
    }
    #hn-print-root table { width: 100%; border-collapse: collapse; border: 1px solid #E5D8D9; border-radius: 10px; overflow: hidden; font-size: 12.5px; }
    #hn-print-root thead tr { background: #FDE8EA; color: #8C0D18; }
    #hn-print-root th { padding: 9px 10px; font-size: 11.5px; font-weight: 700; border-bottom: 1px solid #F3CFD3; }
    #hn-print-root td { padding: 10px; border-bottom: 1px solid #EFE3E4; vertical-align: top; }
    #hn-print-root tbody tr:last-child td { border-bottom: 0; }
    #hn-print-root .sl { color: #8C0D18; font-weight: 700; width: 40px; }
    #hn-print-root .item-name { font-weight: 700; color: #1F1214; }
    #hn-print-root .item-sub { font-size: 11px; color: #6B5B5D; margin-top: 2px; }
    #hn-print-root .num { font-variant-numeric: tabular-nums; }
    #hn-print-root .right { text-align: right; }
    #hn-print-root .center { text-align: center; }
    #hn-print-root .totals {
      width: ${a4Mode ? '320px' : '100%'};
      margin: 16px 0 0 auto;
      border: 1px solid #E5D8D9; border-radius: 10px; background: #FCFAFA; padding: 12px 16px;
      font-size: 12.5px;
    }
    #hn-print-root .tot-row { display: flex; justify-content: space-between; padding: 3px 0; color: #4B393B; }
    #hn-print-root .tot-row strong { color: #1F1214; }
    #hn-print-root .tot-grand {
      display: flex; justify-content: space-between; align-items: center;
      border-top: 1px solid #E5D8D9; margin-top: 6px; padding-top: 8px;
      font-size: 15px; font-weight: 800; color: #8C0D18;
    }
    #hn-print-root .tot-paid { color: #15803D; font-weight: 700; }
    #hn-print-root .tot-due { color: #DC2626; font-weight: 700; }
    #hn-print-root .tot-ok { color: #15803D; font-weight: 700; }
    #hn-print-root .notes {
      margin-top: 14px; padding: 10px 12px; border-radius: 8px;
      background: #FAF7F7; border: 1px solid #EFE3E4; font-size: 11.5px; color: #4B393B;
    }
    #hn-print-root .signs {
      display: grid; grid-template-columns: 1fr 1fr; gap: 36px;
      padding: 46px 26px 16px; text-align: center; font-size: 11.5px; color: #6B5B5D;
    }
    #hn-print-root .sign-line { border-top: 1px solid #B8A5A7; padding-top: 6px; }
    #hn-print-root .footer { text-align: center; padding: 0 20px 16px; font-size: 10.5px; color: #8E7B7D; }
  `;
}

export function printSaleInvoice(
  invoice: SaleInvoice,
  shopSettings: ShopSettings,
  displayLang: Language,
  a4Mode = true,
  products: Product[] = []
): boolean {
  const isEn = displayLang === 'en';
  const totalQty = roundStockQty(invoice.items.reduce((s, it) => s + Number(it.qty || 0), 0));
  const logoSrc = safeImageUrl(shopSettings.logoUrl);
  const logoMarkup = logoSrc
    ? `<img src="${logoSrc}" alt="${escapeHtml(shopSettings.shopName)}" />`
    : escapeHtml(shopSettings.logoText || (shopSettings.shopName || 'S').charAt(0).toUpperCase());

  const rowsHtml = invoice.items
    .map((it, idx) => {
      const linkedProduct = findLinkedProductForItem(it, products);
      const details = extractInvoiceItemDetails(it, linkedProduct);
      const ramRomLine = [
        details.ramLabel ? `${isEn ? 'RAM' : 'র‍্যাম'}: ${details.ramLabel}` : '',
        details.romLabel ? `${isEn ? 'ROM' : 'রোম'}: ${details.romLabel}` : '',
        ...details.extraMeta,
      ]
        .filter(Boolean)
        .join(' · ');
      const colorLine = details.colorLabel
        ? `${isEn ? 'Color' : 'কালার'}: ${details.colorLabel}`
        : '';
      return `<tr>
        <td class="sl num" style="vertical-align:top">${isEn ? idx + 1 : toBnDigits(idx + 1)}</td>
        <td style="vertical-align:top">
          <div class="item-name">${escapeHtml(details.displayName)}</div>
          ${ramRomLine ? `<div class="item-sub">${escapeHtml(ramRomLine)}</div>` : ''}
          ${colorLine ? `<div class="item-sub" style="color:#8C0D18;font-weight:600">${escapeHtml(colorLine)}</div>` : ''}
        </td>
        <td class="center num" style="vertical-align:top">${escapeHtml(formatCount(it.qty, displayLang))} ${escapeHtml(formatUnitLabel(it.unit, displayLang))}</td>
        <td class="right num" style="vertical-align:top">${escapeHtml(formatMoney(it.unitPrice, displayLang))}</td>
        <td class="right num" style="vertical-align:top"><strong>${escapeHtml(formatMoney(it.totalPrice, displayLang))}</strong></td>
      </tr>`;
    })
    .join('');

  const body = `
    <div class="sheet">
      <div class="body">
        <div class="shop-row">
          <div class="shop-left">
            <div class="shop-avatar">${logoMarkup}</div>
            <div>
              <h1 class="shop-name">${escapeHtml(shopSettings.shopName)}</h1>
              <div class="shop-meta">${escapeHtml(shopSettings.phone)}${shopSettings.address ? ` · ${escapeHtml(shopSettings.address)}` : ''}</div>
            </div>
          </div>
          <div class="right">
            <span class="pill" style="margin-top:0">${isEn ? 'CASH MEMO / INVOICE' : 'ক্যাশ মেমো / ইনভয়েস'}</span>
          </div>
        </div>
        <div class="meta-grid">
          <div class="meta-cell left">
            <div class="meta-label">${isEn ? 'Customer' : 'কাস্টমার'}</div>
            <div class="meta-title">${escapeHtml(invoice.customerName)}</div>
            <div class="shop-meta">${escapeHtml(invoice.customerPhone || '-')}</div>
          </div>
          <div class="meta-cell">
            <div class="inv-no">${escapeHtml(invoice.invoiceNo)}</div>
            <div class="shop-meta">${isEn ? 'Date' : 'তারিখ'}: ${escapeHtml(invoice.saleDate)}</div>
            <span class="pill">${escapeHtml(invoice.paymentMethod)}</span>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th class="sl">${isEn ? 'SL' : 'নং'}</th>
              <th style="text-align:left">${isEn ? 'Item' : 'পণ্যের নাম'}</th>
              <th class="center">${isEn ? 'Qty' : 'পরিমাণ'}</th>
              <th class="right">${isEn ? 'Rate' : 'দর'}</th>
              <th class="right">${isEn ? 'Total' : 'মোট'}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="totals">
          <div class="tot-row"><span>${isEn ? 'Total Items & Qty' : 'মোট আইটেম ও পরিমাণ'}</span><strong class="num">${isEn ? `${invoice.items.length} Items · ${formatCount(totalQty, 'en')}` : `${toBnDigits(invoice.items.length)}টি পণ্য • ${formatCount(totalQty, 'bn')}`}</strong></div>
          <div class="tot-row"><span>${isEn ? 'Subtotal' : 'মোট মূল্য'}</span><strong class="num">${escapeHtml(formatMoney(invoice.subtotal, displayLang))}</strong></div>
          ${invoice.discount > 0 ? `<div class="tot-row"><span>${isEn ? 'Discount' : 'ডিসকাউন্ট'}</span><strong class="num">-${escapeHtml(formatMoney(invoice.discount, displayLang))}</strong></div>` : ''}
          <div class="tot-grand"><span>${isEn ? 'Grand Total' : 'সর্বমোট বিল'}</span><span class="num">${escapeHtml(formatMoney(invoice.grandTotal, displayLang))}</span></div>
          <div class="tot-row tot-paid"><span>${isEn ? 'Paid' : 'পরিশোধিত'}</span><span class="num">${escapeHtml(formatMoney(invoice.paidAmount, displayLang))}</span></div>
          <div class="tot-row ${invoice.dueAmount > 0 ? 'tot-due' : 'tot-ok'}"><span>${isEn ? 'Due' : 'বাকি'}</span><span class="num">${escapeHtml(formatMoney(invoice.dueAmount, displayLang))}</span></div>
        </div>
        ${invoice.notes ? `<div class="notes"><strong>${isEn ? 'Notes:' : 'নোট:'}</strong> ${escapeHtml(invoice.notes)}</div>` : ''}
      </div>
      <div class="signs">
        <div class="sign-line">${isEn ? 'Customer Signature' : 'ক্রেতার স্বাক্ষর'}</div>
        <div class="sign-line">${isEn ? 'Seller Signature' : 'বিক্রেতার স্বাক্ষর'}</div>
      </div>
      <div class="footer">${isEn ? 'Thank you for your business!' : 'আমাদের সাথে কেনাকাটার জন্য ধন্যবাদ'}</div>
    </div>
  `;

  return printHtmlDocument(invoice.invoiceNo, buildBaseStyles(a4Mode), body, {
    kind: 'sale',
    saleInvoice: invoice,
    shopSettings,
    displayLang,
  });
}

export function printStockInvoice(
  invoice: StockInvoice,
  shopSettings: ShopSettings,
  displayLang: Language,
  a4Mode = true,
  products: Product[] = []
): boolean {
  const isEn = displayLang === 'en';
  const totalQty = roundStockQty(invoice.items.reduce((s, it) => s + Number(it.qty || 0), 0));
  const cornerSkus = getStockInvoiceCornerSkus(invoice, products);
  const statusLabel = {
    paid: isEn ? 'Paid' : 'পরিশোধিত',
    partial: isEn ? 'Partial' : 'আংশিক পরিশোধ',
    due: isEn ? 'Due' : 'বাকি',
  }[invoice.paymentStatus];
  const logoSrc = safeImageUrl(shopSettings.logoUrl);
  const logoMarkup = logoSrc
    ? `<img src="${logoSrc}" alt="${escapeHtml(shopSettings.shopName)}" />`
    : escapeHtml(shopSettings.logoText || (shopSettings.shopName || 'S').charAt(0).toUpperCase());

  const rowsHtml = invoice.items
    .map((it, idx) => {
      const linkedProduct = findLinkedProductForItem(it, products);
      const d = extractInvoiceItemDetails(it, linkedProduct);
      const ramRom = [
        d.ramLabel ? `${isEn ? 'RAM' : 'র‍্যাম'}: ${d.ramLabel}` : '',
        d.romLabel ? `${isEn ? 'ROM' : 'রোম'}: ${d.romLabel}` : '',
        it.imeiOrSerial ? `IMEI/SN: ${it.imeiOrSerial}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const unitLbl = formatUnitLabel(it.unit, displayLang);
      const colorEntries = getStockItemColorEntries(it, linkedProduct);
      const colorLinesHtml = colorEntries
        .map((entry, cIdx) => {
          const numLbl = isEn ? `${cIdx + 1}.` : `${toBnDigits(cIdx + 1)}.`;
          const qtyPart =
            entry.qty !== undefined
              ? ` - ${formatCount(entry.qty, displayLang)} ${unitLbl}`
              : '';
          return `<div style="font-size:11px;font-weight:600;color:#3B2A2C;margin-top:2px;"><span style="color:#8C0D18;font-weight:700;">${escapeHtml(numLbl)}</span> ${escapeHtml(entry.color)}${escapeHtml(qtyPart)}</div>`;
        })
        .join('');
      return `<tr>
        <td class="sl num">${isEn ? idx + 1 : toBnDigits(idx + 1)}</td>
        <td>
          <div class="item-name">${escapeHtml(d.displayName)}</div>
          ${ramRom ? `<div class="item-sub">${escapeHtml(ramRom)}</div>` : ''}
          ${colorLinesHtml}
        </td>
        <td class="center num">${escapeHtml(formatCount(it.qty, displayLang))} ${escapeHtml(unitLbl)}</td>
        <td class="right num">${escapeHtml(formatMoney(it.unitPrice, displayLang))}</td>
        <td class="right num"><strong>${escapeHtml(formatMoney(it.totalPrice, displayLang))}</strong></td>
      </tr>`;
    })
    .join('');

  const body = `
    <div class="sheet">
      <div class="body">
        <div class="shop-row">
          <div class="shop-left">
            <div class="shop-avatar">${logoMarkup}</div>
            <div>
              <h1 class="shop-name">${escapeHtml(shopSettings.shopName)}</h1>
              <div class="shop-meta">${escapeHtml(shopSettings.phone)}${shopSettings.address ? ` · ${escapeHtml(shopSettings.address)}` : ''}</div>
            </div>
          </div>
          <div class="right">
            <span class="pill" style="margin-top:0;margin-bottom:4px">${isEn ? 'STOCK PURCHASE INVOICE' : 'স্টক ক্রয় ইনভয়েস'}</span>
            <div class="meta-label" style="margin-top:4px">${isEn ? 'Status' : 'অবস্থা'}: <strong style="color:${invoice.dueAmount <= 0 ? '#15803D' : invoice.paidAmount > 0 ? '#B45309' : '#DC2626'}">${escapeHtml(statusLabel)}</strong></div>
            ${cornerSkus.length > 0 ? `<div style="margin-top:4px;font-size:10.5px;font-weight:700;color:#4B393B;background:#FAF5F5;border:1px solid #E7D7D8;border-radius:4px;padding:1px 6px;display:inline-block;">SKU: ${escapeHtml(cornerSkus.join(', '))}</div>` : ''}
          </div>
        </div>
        <div class="meta-grid">
          <div class="meta-cell left">
            <div class="meta-label">${isEn ? 'Supplier' : 'সাপ্লায়ার / সরবরাহকারী'}</div>
            <div class="meta-title">${escapeHtml(invoice.supplierName)}</div>
            <div class="shop-meta">${escapeHtml(invoice.supplierPhone || '-')}${invoice.supplierAddress ? ` · ${escapeHtml(invoice.supplierAddress)}` : ''}</div>
          </div>
          <div class="meta-cell">
            <div class="inv-no">${escapeHtml(invoice.invoiceNo)}</div>
            <div class="shop-meta">${isEn ? 'Purchase Date' : 'ক্রয়ের তারিখ'}: ${escapeHtml(invoice.purchaseDate)}</div>
            <span class="pill">${escapeHtml(invoice.paymentMethod)}</span>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th class="sl">${isEn ? 'SL' : 'নং'}</th>
              <th style="text-align:left">${isEn ? 'Product & Details' : 'পণ্যের নাম ও বিবরণ'}</th>
              <th class="center">${isEn ? 'Qty' : 'পরিমাণ'}</th>
              <th class="right">${isEn ? 'Purchase Rate' : 'ক্রয় দর'}</th>
              <th class="right">${isEn ? 'Total' : 'মোট'}</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
        <div class="totals">
          <div class="tot-row"><span>${isEn ? 'Total Items & Qty' : 'মোট আইটেম ও পরিমাণ'}</span><strong class="num">${isEn ? `${invoice.items.length} Items · ${formatCount(totalQty, 'en')}` : `${toBnDigits(invoice.items.length)}টি পণ্য • ${formatCount(totalQty, 'bn')}`}</strong></div>
          <div class="tot-row"><span>${isEn ? 'Subtotal' : 'মোট ক্রয় মূল্য'}</span><strong class="num">${escapeHtml(formatMoney(invoice.subtotal, displayLang))}</strong></div>
          ${invoice.discount > 0 ? `<div class="tot-row"><span>${isEn ? 'Discount' : 'ডিসকাউন্ট'}</span><strong class="num">-${escapeHtml(formatMoney(invoice.discount, displayLang))}</strong></div>` : ''}
          <div class="tot-grand"><span>${isEn ? 'Total Purchase' : 'সর্বমোট বিল'}</span><span class="num">${escapeHtml(formatMoney(invoice.totalAmount, displayLang))}</span></div>
          <div class="tot-row tot-paid"><span>${isEn ? 'Paid' : 'পরিশোধিত'}</span><span class="num">${escapeHtml(formatMoney(invoice.paidAmount, displayLang))}</span></div>
          <div class="tot-row ${invoice.dueAmount > 0 ? 'tot-due' : 'tot-ok'}"><span>${isEn ? 'Due' : 'বাকি'}</span><span class="num">${escapeHtml(formatMoney(invoice.dueAmount, displayLang))}</span></div>
        </div>
        ${invoice.notes ? `<div class="notes"><strong>${isEn ? 'Notes:' : 'নোট:'}</strong> ${escapeHtml(invoice.notes)}</div>` : ''}
      </div>
      <div class="signs">
        <div class="sign-line">${isEn ? 'Supplier Signature' : 'সাপ্লায়ারের স্বাক্ষর'}</div>
        <div class="sign-line">${isEn ? 'Authorized Receiver' : 'গ্রহীতার স্বাক্ষর'}</div>
      </div>
      <div class="footer">${escapeHtml(shopSettings.shopName)}${shopSettings.phone ? ` · ${escapeHtml(shopSettings.phone)}` : ''}</div>
    </div>
  `;

  return printHtmlDocument(invoice.invoiceNo, buildBaseStyles(a4Mode), body, {
    kind: 'stock',
    stockInvoice: invoice,
    shopSettings,
    displayLang,
  });
}

export interface DailyReportPrintData {
  date: string;
  products?: Product[];
  salesInvoices: SaleInvoice[];
  expenses: Expense[];
  totalSales: number;
  totalSalesPaid: number;
  totalSalesDue: number;
  totalProductCost: number;
  totalExpenses: number;
  grossProfit: number;
  grossLoss: number;
  netResult: number;
  cashAfterExpense: number;
}

export function printDailyReport(
  data: DailyReportPrintData,
  shopSettings: ShopSettings,
  displayLang: Language,
  isOwner: boolean
): boolean {
  const isEn = displayLang === 'en';
  const reportNo = `DR-${data.date.replace(/-/g, '')}`;
  const formattedDate = formatDisplayDate(data.date, displayLang);
  const logoSrc = safeImageUrl(shopSettings.logoUrl);
  const logoMarkup = logoSrc
    ? `<img src="${logoSrc}" alt="${escapeHtml(shopSettings.shopName)}" />`
    : escapeHtml(shopSettings.logoText || (shopSettings.shopName || 'S').charAt(0).toUpperCase());

  const extraStyles = `
    #hn-print-root .ledger-box {
      border: 1px solid #E5D8D9;
      border-radius: 12px;
      padding: 10px 22px 18px;
      background: #FFFFFF;
      margin-bottom: 18px;
    }
    #hn-print-root .ledger-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 0;
      border-bottom: 1px solid #EFE3E4;
      font-size: 14px;
    }
    #hn-print-root .ledger-label { font-weight: 700; color: #1F1214; }
    #hn-print-root .ledger-sub { font-size: 11px; color: #7D6669; font-weight: 500; margin-top: 2px; }
    #hn-print-root .ledger-val { font-size: 16px; font-weight: 800; font-variant-numeric: tabular-nums; color: #1F1214; }
    #hn-print-root .ledger-line { border-top: 2px solid #1F1214; margin: 10px 0 12px; }
    #hn-print-root .ledger-result {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 14px 16px;
      border-radius: 10px;
      font-size: 17px;
      font-weight: 800;
    }
    #hn-print-root .ledger-result.pos { background: #F0FDF4; border: 1px solid #BBF7D0; color: #15803D; }
    #hn-print-root .ledger-result.neg { background: #FEF2F2; border: 1px solid #FECACA; color: #DC2626; }
    #hn-print-root .ledger-result.brand { background: #FDF0F1; border: 1px solid #EED3D5; color: #8C0D18; }
    #hn-print-root .ledger-meta {
      display: flex;
      justify-content: space-between;
      font-size: 11.5px;
      color: #6B5B5D;
      margin-top: 10px;
      padding-top: 8px;
      border-top: 1px dashed #E5D8D9;
    }
    #hn-print-root .dr-sec-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin: 16px 0 6px;
      padding-bottom: 4px;
      border-bottom: 1.5px solid #8C0D18;
      font-size: 12.5px;
      font-weight: 800;
      color: #8C0D18;
    }
  `;

  const salesRowsHtml = data.salesInvoices
    .map((inv, idx) => {
      const summary = getInvoiceProductSummary(inv, displayLang);
      const label = summary.extraCount > 0 ? `${summary.title} (+${summary.extraCount})` : summary.title;
      return `<tr>
        <td class="sl num">${isEn ? idx + 1 : toBnDigits(idx + 1)}</td>
        <td>
          <div class="item-name">${escapeHtml(label)}</div>
          <div class="item-sub">${escapeHtml(inv.invoiceNo)} · ${escapeHtml(inv.customerName)}</div>
        </td>
        <td class="right num tot-paid">${escapeHtml(formatMoney(inv.paidAmount, displayLang))}</td>
        <td class="right num ${inv.dueAmount > 0 ? 'tot-due' : ''}">${escapeHtml(formatMoney(inv.dueAmount, displayLang))}</td>
        <td class="right num"><strong>${escapeHtml(formatMoney(inv.grandTotal, displayLang))}</strong></td>
      </tr>`;
    })
    .join('');

  const expenseRowsHtml = data.expenses
    .map((ex, idx) => `<tr>
      <td class="sl num">${isEn ? idx + 1 : toBnDigits(idx + 1)}</td>
      <td>
        <div class="item-name">${escapeHtml(formatExpenseTitle(ex, displayLang))}</div>
        ${(() => {
          const d = formatExpenseDescription(ex, displayLang);
          return d ? `<div class="item-sub">${escapeHtml(d)}</div>` : '';
        })()}
      </td>
      <td>${escapeHtml(formatExpenseCategory(ex.category, displayLang))}</td>
      <td class="right num"><strong>${escapeHtml(formatMoney(ex.amount, displayLang))}</strong></td>
    </tr>`)
    .join('');

  const stockListAll = Array.isArray(data.products) ? data.products : [];
  const inStockList = stockListAll
    .filter((p) => (Number(p.stockQty) || 0) > 0)
    .sort((a, b) => {
      const pA = isOwner ? Number(a.purchasePrice) || 0 : Number(a.sellingPrice) || 0;
      const pB = isOwner ? Number(b.purchasePrice) || 0 : Number(b.sellingPrice) || 0;
      return pB * (Number(b.stockQty) || 0) - pA * (Number(a.stockQty) || 0);
    });
  const totalStockUnits = roundStockQty(
    inStockList.reduce((s, p) => s + Math.max(0, Number(p.stockQty) || 0), 0)
  );
  const totalStockAmount = inStockList.reduce((s, p) => {
    const unitRate = isOwner ? Number(p.purchasePrice) || 0 : Number(p.sellingPrice) || 0;
    return s + Math.max(0, unitRate) * Math.max(0, Number(p.stockQty) || 0);
  }, 0);
  const stockRowsHtml = inStockList
    .map((p, idx) => {
      const parsed = parseProductDisplay(p);
      const specMeta = [
        p.brand || '',
        parsed.ramLabel ? `${isEn ? 'RAM' : 'র‍্যাম'}: ${parsed.ramLabel}` : '',
        parsed.romLabel ? `${isEn ? 'ROM' : 'রোম'}: ${parsed.romLabel}` : '',
      ]
        .filter(Boolean)
        .join(' · ');
      const unitLabel = formatUnitLabel(p.unit, displayLang);
      const mergedColors = getMergedProductColors(p);
      const colorText =
        mergedColors.length > 0
          ? mergedColors
              .map((clr) => {
                const eq = getColorStockQty(p, clr);
                const cQty = eq !== undefined ? eq : mergedColors.length === 1 ? p.stockQty : undefined;
                return cQty !== undefined ? `${clr}: ${formatCount(cQty, displayLang)} ${unitLabel}` : clr;
              })
              .join(', ')
          : '-';
      const qty = Math.max(0, roundStockQty(Number(p.stockQty) || 0));
      const unitRate = Math.max(0, isOwner ? Number(p.purchasePrice) || 0 : Number(p.sellingPrice) || 0);
      const rowTotal = unitRate * qty;
      return `<tr>
        <td class="sl num">${isEn ? idx + 1 : toBnDigits(idx + 1)}</td>
        <td>
          <div class="item-name">${escapeHtml(parsed.displayName)}</div>
          ${specMeta ? `<div class="item-sub">${escapeHtml(specMeta)}</div>` : ''}
        </td>
        <td style="font-size:11px;color:#3B2A2C">${escapeHtml(colorText)}</td>
        <td class="right num">${escapeHtml(formatCount(qty, displayLang))} ${escapeHtml(unitLabel)}</td>
        <td class="right num">${escapeHtml(formatMoney(unitRate, displayLang))}</td>
        <td class="right num"><strong>${escapeHtml(formatMoney(rowTotal, displayLang))}</strong></td>
      </tr>`;
    })
    .join('');

  const stockListSectionHtml =
    inStockList.length > 0
      ? `<div class="dr-sec-head" style="margin-top:8px">
          <span>${isEn ? 'Stock Product List' : 'স্টকের পণ্যের সম্পূর্ণ তালিকা'} (${escapeHtml(formatCount(inStockList.length, displayLang))} ${isEn ? 'items' : 'টি'} · ${escapeHtml(formatCount(totalStockUnits, displayLang))} ${isEn ? 'pcs' : 'পিস'})</span>
          <span>${escapeHtml(formatMoney(totalStockAmount, displayLang))}</span>
        </div>
        <table style="margin-bottom:14px">
          <thead>
            <tr>
              <th class="sl">${isEn ? 'SL' : 'নং'}</th>
              <th style="text-align:left">${isEn ? 'Product / RAM & ROM' : 'পণ্যের নাম / র‍্যাম ও রোম'}</th>
              <th style="text-align:left">${isEn ? 'Colors & Stock' : 'কালার ও স্টক'}</th>
              <th class="right">${isEn ? 'Qty' : 'পরিমাণ'}</th>
              <th class="right">${isOwner ? (isEn ? 'Unit Cost' : 'ক্রয় দর') : isEn ? 'Price' : 'বিক্রয় দর'}</th>
              <th class="right">${isEn ? 'Total' : 'মোট মূল্য'}</th>
            </tr>
          </thead>
          <tbody>${stockRowsHtml}</tbody>
          <tfoot>
            <tr style="background:#FDF0F1;color:#8C0D18;font-weight:800">
              <td colspan="3" style="padding:7px 8px;text-align:left">${isEn ? 'Total Stock' : 'সর্বমোট স্টক'} (${escapeHtml(formatCount(inStockList.length, displayLang))} ${isEn ? 'products' : 'টি পণ্য'})</td>
              <td class="right num" style="padding:7px 8px">${escapeHtml(formatCount(totalStockUnits, displayLang))} ${isEn ? 'pcs' : 'পিস'}</td>
              <td></td>
              <td class="right num" style="padding:7px 8px">${escapeHtml(formatMoney(totalStockAmount, displayLang))}</td>
            </tr>
          </tfoot>
        </table>`
      : '';

  const ledgerContent = isOwner
    ? `
      <div class="ledger-row">
        <div>
          <div class="ledger-label">${isEn ? 'Total Sales' : 'মোট বিক্রি'}</div>
          <div class="ledger-sub">${escapeHtml(formatCount(data.salesInvoices.length, displayLang))} ${isEn ? 'invoices' : 'টি বিক্রির বিল'}</div>
        </div>
        <div class="ledger-val">${escapeHtml(formatMoney(data.totalSales, displayLang))}</div>
      </div>
      <div class="ledger-row">
        <div>
          <div class="ledger-label">${isEn ? 'Total Product Cost' : 'পণ্যের মোট কস্টিং (কেনা মূল্য)'}</div>
          <div class="ledger-sub">${isEn ? 'Cost of goods sold' : 'বিক্রিত পণ্যের ক্রয় মূল্য'}</div>
        </div>
        <div class="ledger-val" style="color:#4B393B">${escapeHtml(formatMoney(data.totalProductCost, displayLang))}</div>
      </div>
      <div class="ledger-row">
        <div>
          <div class="ledger-label">${isEn ? 'Daily Expenses' : 'দৈনিক খরচ'}</div>
          <div class="ledger-sub">${escapeHtml(formatCount(data.expenses.length, displayLang))} ${isEn ? 'entries' : 'টি খরচের এন্ট্রি'}</div>
        </div>
        <div class="ledger-val" style="color:#C2410C">${data.totalExpenses > 0 ? '-' : ''}${escapeHtml(formatMoney(data.totalExpenses, displayLang))}</div>
      </div>
      <div class="ledger-row">
        <div class="ledger-label" style="color:#15803D">${isEn ? 'Daily Profit' : 'দৈনিক লাভ'}</div>
        <div class="ledger-val" style="color:#15803D">${escapeHtml(formatMoney(data.grossProfit, displayLang))}</div>
      </div>
      <div class="ledger-row" style="border-bottom:0">
        <div class="ledger-label" style="color:#DC2626">${isEn ? 'Daily Loss' : 'দৈনিক লস'}</div>
        <div class="ledger-val" style="color:#DC2626">${data.grossLoss > 0 ? '-' : ''}${escapeHtml(formatMoney(data.grossLoss, displayLang))}</div>
      </div>
      <div class="ledger-line"></div>
      <div class="ledger-result ${data.netResult >= 0 ? 'pos' : 'neg'}">
        <span>${data.netResult >= 0 ? (isEn ? 'Total Net Profit' : 'মোট নিট লাভ') : isEn ? 'Total Net Loss' : 'মোট নিট লস'}</span>
        <span class="num">${data.netResult < 0 ? '-' : ''}${escapeHtml(formatMoney(Math.abs(data.netResult), displayLang))}</span>
      </div>
      <div class="ledger-meta">
        <span>${isEn ? 'Cash Collected' : 'নগদ আদায়'}: <strong style="color:#15803D">${escapeHtml(formatMoney(data.totalSalesPaid, displayLang))}</strong></span>
        <span>${isEn ? "Today's Due" : 'আজকের বাকি'}: <strong style="color:${data.totalSalesDue > 0 ? '#DC2626' : '#15803D'}">${escapeHtml(formatMoney(data.totalSalesDue, displayLang))}</strong></span>
      </div>
    `
    : `
      <div class="ledger-row">
        <div class="ledger-label">${isEn ? 'Total Sales' : 'মোট বিক্রি'}</div>
        <div class="ledger-val">${escapeHtml(formatMoney(data.totalSales, displayLang))}</div>
      </div>
      <div class="ledger-row">
        <div class="ledger-label" style="color:#15803D">${isEn ? 'Cash Collected' : 'নগদ আদায়'}</div>
        <div class="ledger-val" style="color:#15803D">${escapeHtml(formatMoney(data.totalSalesPaid, displayLang))}</div>
      </div>
      <div class="ledger-row">
        <div class="ledger-label" style="color:#DC2626">${isEn ? "Today's Due" : 'আজকের বাকি'}</div>
        <div class="ledger-val" style="color:#DC2626">${escapeHtml(formatMoney(data.totalSalesDue, displayLang))}</div>
      </div>
      <div class="ledger-row" style="border-bottom:0">
        <div class="ledger-label">${isEn ? 'Daily Expenses' : 'দৈনিক খরচ'}</div>
        <div class="ledger-val" style="color:#C2410C">${data.totalExpenses > 0 ? '-' : ''}${escapeHtml(formatMoney(data.totalExpenses, displayLang))}</div>
      </div>
      <div class="ledger-line"></div>
      <div class="ledger-result brand">
        <span>${isEn ? 'Cash After Expenses' : 'খরচ বাদে নগদ'}</span>
        <span class="num">${data.cashAfterExpense < 0 ? '-' : ''}${escapeHtml(formatMoney(Math.abs(data.cashAfterExpense), displayLang))}</span>
      </div>
    `;

  const body = `
    <div class="sheet">
      <div class="body">
        <div class="shop-row">
          <div class="shop-left">
            <div class="shop-avatar">${logoMarkup}</div>
            <div>
              <h1 class="shop-name">${escapeHtml(shopSettings.shopName)}</h1>
              <div class="shop-meta">${escapeHtml(shopSettings.phone)}${shopSettings.address ? ` · ${escapeHtml(shopSettings.address)}` : ''}</div>
            </div>
          </div>
          <div class="right">
            <span class="pill" style="margin-top:0">${isEn ? 'DAILY REPORT' : 'ডেইলি রিপোর্ট'}</span>
            <div class="inv-no" style="margin-top:4px">${escapeHtml(reportNo)}</div>
            <div class="shop-meta">${isEn ? 'Date' : 'তারিখ'}: <strong>${escapeHtml(formattedDate)}</strong></div>
          </div>
        </div>

        ${stockListSectionHtml}

        <div class="dr-sec-head">
          <span>${isEn ? "Today's Daily Report" : 'আজকের দৈনিক রিপোর্ট'}</span>
          <span>${escapeHtml(formattedDate)}</span>
        </div>
        <div class="ledger-box">${ledgerContent}</div>

        ${
          data.salesInvoices.length > 0
            ? `<div class="dr-sec-head">
                <span>${isEn ? 'Sales List' : 'আজকের বিক্রির তালিকা'}</span>
                <span>${escapeHtml(formatMoney(data.totalSales, displayLang))}</span>
              </div>
              <table>
                <thead>
                  <tr>
                    <th class="sl">${isEn ? 'SL' : 'নং'}</th>
                    <th style="text-align:left">${isEn ? 'Product / Invoice / Customer' : 'পণ্য / ইনভয়েস / কাস্টমার'}</th>
                    <th class="right">${isEn ? 'Paid' : 'নগদ'}</th>
                    <th class="right">${isEn ? 'Due' : 'বাকি'}</th>
                    <th class="right">${isEn ? 'Total' : 'মোট'}</th>
                  </tr>
                </thead>
                <tbody>${salesRowsHtml}</tbody>
              </table>`
            : ''
        }

        ${
          data.expenses.length > 0
            ? `<div class="dr-sec-head">
                <span>${isEn ? 'Expenses List' : 'আজকের খরচের তালিকা'}</span>
                <span>${escapeHtml(formatMoney(data.totalExpenses, displayLang))}</span>
              </div>
              <table>
                <thead>
                  <tr>
                    <th class="sl">${isEn ? 'SL' : 'নং'}</th>
                    <th style="text-align:left">${isEn ? 'Item / Note' : 'খরচের বিবরণ'}</th>
                    <th style="text-align:left">${isEn ? 'Category' : 'ধরন'}</th>
                    <th class="right">${isEn ? 'Amount' : 'পরিমাণ'}</th>
                  </tr>
                </thead>
                <tbody>${expenseRowsHtml}</tbody>
              </table>`
            : ''
        }
      </div>

      <div class="signs">
        <div class="sign-line">${isEn ? 'Prepared By / Cashier' : 'হিসাবরক্ষক / ক্যাশিয়ার'}</div>
        <div class="sign-line">${isEn ? 'Owner Signature' : 'মালিকের স্বাক্ষর'}</div>
      </div>
      <div class="footer">${escapeHtml(shopSettings.shopName)} · ${escapeHtml(formattedDate)}</div>
    </div>
  `;

  return printHtmlDocument(reportNo, `${buildBaseStyles(true)}\n${extraStyles}`, body, {
    kind: 'daily-report',
    shopSettings,
    displayLang,
  });
}

export interface CashVoucherPrintData {
  voucherNo: string;
  invoiceNo: string;
  supplierName: string;
  supplierPhone?: string;
  productSummary?: string;
  date: string;
  method: string;
  totalBill: number;
  prevPaid: number;
  paidNow: number;
  remainingDue: number;
  note?: string;
}

const BN_NUM_0_99 = [
  '',
  'এক', 'দুই', 'তিন', 'চার', 'পাঁচ', 'ছয়', 'সাত', 'আট', 'নয়', 'দশ',
  'এগারো', 'বারো', 'তেরো', 'চৌদ্দ', 'পনেরো', 'ষোল', 'সতেরো', 'আঠারো', 'উনিশ', 'বিশ',
  'একুশ', 'বাইশ', 'তেইশ', 'চব্বিশ', 'পঁচিশ', 'ছাব্বিশ', 'সাতাশ', 'আটাশ', 'ঊনত্রিশ', 'ত্রিশ',
  'একত্রিশ', 'বত্রিশ', 'তেত্রিশ', 'চৌত্রিশ', 'পঁয়ত্রিশ', 'ছত্রিশ', 'সাঁইত্রিশ', 'আটত্রিশ', 'ঊনচল্লিশ', 'চল্লিশ',
  'একচল্লিশ', 'বিয়াল্লিশ', 'তেতাল্লিশ', 'চুয়াল্লিশ', 'পঁয়তাল্লিশ', 'ছেচল্লিশ', 'সাতচল্লিশ', 'আটচল্লিশ', 'ঊনপঞ্চাশ', 'পঞ্চাশ',
  'একান্ন', 'বায়ান্ন', 'তিপ্পান্ন', 'চুয়ান্ন', 'পঞ্চান্ন', 'ছাপ্পান্ন', 'সাতান্ন', 'আটান্ন', 'ঊনষাট', 'ষাট',
  'একষট্টি', 'বাষট্টি', 'তেষট্টি', 'চৌষট্টি', 'পঁয়ষট্টি', 'ছেষট্টি', 'সাতষট্টি', 'আটষট্টি', 'ঊনসত্তর', 'সত্তর',
  'একাত্তর', 'বাহাত্তর', 'তিয়াত্তর', 'চুয়াত্তর', 'পঁচাত্তর', 'ছিয়াত্তর', 'সাতাত্তর', 'আটাত্তর', 'ঊনআশি', 'আশি',
  'একাশি', 'বিরাশি', 'তিরাশি', 'চুরাশি', 'পঁচাশি', 'ছিয়াশি', 'সাতাশি', 'আটাশি', 'ঊননব্বই', 'নব্বই',
  'একানব্বই', 'বিরানব্বই', 'তিরানব্বই', 'চুরানব্বই', 'পঁচানব্বই', 'ছিয়ানব্বই', 'সাতানব্বই', 'আটানব্বই', 'নিরানব্বই',
];

const EN_ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
  'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
  'Seventeen', 'Eighteen', 'Nineteen',
];
const EN_TENS = [
  '', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety',
];

function intToEnglishWords(n: number): string {
  if (n === 0) return 'Zero';
  if (n < 20) return EN_ONES[n];
  if (n < 100) {
    return `${EN_TENS[Math.floor(n / 10)]}${n % 10 ? ` ${EN_ONES[n % 10]}` : ''}`;
  }
  if (n < 1000) {
    return `${EN_ONES[Math.floor(n / 100)]} Hundred${n % 100 ? ` ${intToEnglishWords(n % 100)}` : ''}`;
  }
  if (n < 100000) {
    return `${intToEnglishWords(Math.floor(n / 1000))} Thousand${n % 1000 ? ` ${intToEnglishWords(n % 1000)}` : ''}`;
  }
  if (n < 10000000) {
    return `${intToEnglishWords(Math.floor(n / 100000))} Lakh${n % 100000 ? ` ${intToEnglishWords(n % 100000)}` : ''}`;
  }
  return `${intToEnglishWords(Math.floor(n / 10000000))} Crore${n % 10000000 ? ` ${intToEnglishWords(n % 10000000)}` : ''}`;
}

function intToBanglaWords(n: number): string {
  if (n === 0) return 'শূন্য';
  const parts: string[] = [];
  const crore = Math.floor(n / 10000000);
  let rem = n % 10000000;
  if (crore > 0) parts.push(`${intToBanglaWords(crore)} কোটি`);
  const lakh = Math.floor(rem / 100000);
  rem %= 100000;
  if (lakh > 0) parts.push(`${BN_NUM_0_99[lakh]} লক্ষ`);
  const thousand = Math.floor(rem / 1000);
  rem %= 1000;
  if (thousand > 0) parts.push(`${BN_NUM_0_99[thousand]} হাজার`);
  const hundred = Math.floor(rem / 100);
  rem %= 100;
  if (hundred > 0) parts.push(`${BN_NUM_0_99[hundred]} শত`);
  if (rem > 0) parts.push(BN_NUM_0_99[rem]);
  return parts.join(' ');
}

export function amountToWords(amount: number, lang: Language): string {
  const safe = Math.max(0, Number(amount) || 0);
  const whole = Math.floor(safe + 1e-9);
  const poisha = Math.round((safe - whole) * 100);
  if (lang === 'en') {
    const main = `${intToEnglishWords(whole)} Taka`;
    return poisha > 0 ? `${main} and ${intToEnglishWords(poisha)} Paisa Only` : `${main} Only`;
  }
  const main = `${intToBanglaWords(whole)} টাকা`;
  return poisha > 0 ? `${main} ${intToBanglaWords(poisha)} পয়সা মাত্র` : `${main} মাত্র`;
}

export function printCashVoucher(
  voucher: CashVoucherPrintData,
  shopSettings: ShopSettings,
  displayLang: Language
): boolean {
  const isEn = displayLang === 'en';
  const formattedDate = voucher.date ? formatDisplayDate(voucher.date, displayLang) : '-';
  const logoSrc = safeImageUrl(shopSettings.logoUrl);
  const logoMarkup = logoSrc
    ? `<img src="${logoSrc}" alt="${escapeHtml(shopSettings.shopName)}" />`
    : escapeHtml(shopSettings.logoText || (shopSettings.shopName || 'S').charAt(0).toUpperCase());
  const wordsText = amountToWords(voucher.paidNow, displayLang);
  const statusLabel =
    voucher.remainingDue <= 0
      ? isEn
        ? 'Fully Paid'
        : 'সম্পূর্ণ পরিশোধিত'
      : isEn
      ? 'Partial Payment'
      : 'আংশিক পরিশোধ';

  const voucherStyles = `
    #hn-print-root .voucher-frame {
      width: 100%;
      max-width: 720px;
      margin: 0 auto;
      border: 2px dashed #B58E92;
      border-radius: 14px;
      padding: 8px;
      background: #FFFFFF;
    }
    #hn-print-root .voucher-inner {
      border: 1.5px solid #8C0D18;
      border-radius: 10px;
      overflow: hidden;
      background: #FFFFFF;
    }
    #hn-print-root .v-top {
      background: #8C0D18;
      color: #FFFFFF;
      padding: 14px 22px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
    }
    #hn-print-root .v-brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    #hn-print-root .v-logo {
      width: 44px;
      height: 44px;
      border-radius: 10px;
      background: #FFFFFF;
      color: #8C0D18;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 18px;
      overflow: hidden;
      flex-shrink: 0;
    }
    #hn-print-root .v-logo img { width: 100%; height: 100%; object-fit: cover; }
    #hn-print-root .v-shop-name { margin: 0; font-size: 19px; font-weight: 800; letter-spacing: 0.01em; }
    #hn-print-root .v-shop-meta { font-size: 11.5px; opacity: 0.92; margin-top: 2px; }
    #hn-print-root .v-badge-wrap { text-align: right; flex-shrink: 0; }
    #hn-print-root .v-title-badge {
      display: inline-block;
      background: #FCD34D;
      color: #1F1214;
      font-size: 13px;
      font-weight: 800;
      padding: 5px 14px;
      border-radius: 999px;
    }
    #hn-print-root .v-body { padding: 18px 22px 20px; }
    #hn-print-root .v-meta-strip {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 10px;
      background: #FCF7F7;
      border: 1px solid #E5D3D5;
      border-radius: 10px;
      padding: 10px 14px;
      margin-bottom: 14px;
      font-size: 12px;
    }
    #hn-print-root .v-meta-label { color: #7D6669; font-size: 10.5px; font-weight: 600; margin-bottom: 2px; }
    #hn-print-root .v-meta-val { color: #1F1214; font-weight: 800; font-size: 12.5px; }
    #hn-print-root .v-meta-val.mono { font-variant-numeric: tabular-nums; }
    #hn-print-root .v-party-grid {
      display: grid;
      grid-template-columns: 1.35fr 1fr;
      gap: 10px;
      margin-bottom: 14px;
      font-size: 12px;
    }
    #hn-print-root .v-box {
      border: 1px solid #E5D3D5;
      border-radius: 10px;
      padding: 10px 14px;
      background: #FFFFFF;
    }
    #hn-print-root .v-box-title {
      font-size: 10.5px;
      font-weight: 700;
      color: #8C0D18;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      margin-bottom: 4px;
    }
    #hn-print-root .v-party-name { font-size: 15px; font-weight: 800; color: #1F1214; }
    #hn-print-root .v-party-sub { font-size: 11.5px; color: #5A4044; margin-top: 2px; }
    #hn-print-root .v-table {
      width: 100%;
      border-collapse: collapse;
      margin-bottom: 12px;
      font-size: 12.5px;
    }
    #hn-print-root .v-table th {
      background: #FDF0F1;
      color: #8C0D18;
      border: 1px solid #DFCBCD;
      padding: 8px 12px;
      font-size: 11.5px;
      font-weight: 800;
      text-align: left;
    }
    #hn-print-root .v-table th.right, #hn-print-root .v-table td.right { text-align: right; }
    #hn-print-root .v-table th.center, #hn-print-root .v-table td.center { text-align: center; }
    #hn-print-root .v-table td {
      border: 1px solid #E5D3D5;
      padding: 9px 12px;
      color: #1F1214;
      vertical-align: top;
    }
    #hn-print-root .v-table .v-paid-row td {
      background: #ECFDF5;
      color: #065F46;
      font-weight: 800;
      font-size: 14px;
      border-color: #A7F3D0;
    }
    #hn-print-root .v-table .v-rem-row td {
      font-weight: 700;
      background: #FAF7F7;
    }
    #hn-print-root .v-num { font-variant-numeric: tabular-nums; white-space: nowrap; }
    #hn-print-root .v-words {
      border: 1px dashed #8C0D18;
      background: #FCF7F7;
      border-radius: 8px;
      padding: 9px 14px;
      font-size: 12px;
      color: #1F1214;
      margin-bottom: 10px;
    }
    #hn-print-root .v-words strong { color: #8C0D18; }
    #hn-print-root .v-note {
      font-size: 11.5px;
      color: #4B393B;
      background: #FAF7F7;
      border: 1px solid #E5D3D5;
      border-radius: 8px;
      padding: 7px 12px;
      margin-bottom: 10px;
    }
    #hn-print-root .v-signs {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 24px;
      padding: 36px 8px 6px;
      text-align: center;
      font-size: 11.5px;
      font-weight: 700;
      color: #4B393B;
    }
    #hn-print-root .v-sign-line {
      border-top: 1.5px solid #8D7477;
      padding-top: 6px;
    }
    #hn-print-root .v-footer {
      border-top: 1px solid #EFE3E4;
      background: #FCF7F7;
      padding: 8px 22px;
      display: flex;
      justify-content: space-between;
      font-size: 10.5px;
      color: #7D6669;
    }
  `;

  const body = `
    <div class="voucher-frame">
      <div class="voucher-inner">
        <div class="v-top">
          <div class="v-brand">
            <div class="v-logo">${logoMarkup}</div>
            <div>
              <h1 class="v-shop-name">${escapeHtml(shopSettings.shopName)}</h1>
              <div class="v-shop-meta">${escapeHtml(shopSettings.phone)}${shopSettings.address ? ` · ${escapeHtml(shopSettings.address)}` : ''}</div>
            </div>
          </div>
          <div class="v-badge-wrap">
            <div class="v-title-badge">${isEn ? 'PAYMENT CASH VOUCHER' : 'পরিশোধ ক্যাশ ভাউচার'}</div>
          </div>
        </div>

        <div class="v-body">
          <div class="v-meta-strip">
            <div>
              <div class="v-meta-label">${isEn ? 'Voucher No' : 'ভাউচার নং'}</div>
              <div class="v-meta-val mono" style="color:#8C0D18">${escapeHtml(voucher.voucherNo)}</div>
            </div>
            <div style="text-align:center">
              <div class="v-meta-label">${isEn ? 'Payment Date' : 'পরিশোধের তারিখ'}</div>
              <div class="v-meta-val">${escapeHtml(formattedDate)}</div>
            </div>
            <div style="text-align:right">
              <div class="v-meta-label">${isEn ? 'Payment Method' : 'পেমেন্ট মাধ্যম'}</div>
              <div class="v-meta-val">${escapeHtml(voucher.method)}</div>
            </div>
          </div>

          <div class="v-party-grid">
            <div class="v-box">
              <div class="v-box-title">${isEn ? 'Paid To (Supplier)' : 'প্রাপক (সাপ্লায়ার)'}</div>
              <div class="v-party-name">${escapeHtml(voucher.supplierName)}</div>
              ${voucher.supplierPhone ? `<div class="v-party-sub v-num">${isEn ? 'Phone' : 'ফোন'}: ${escapeHtml(voucher.supplierPhone)}</div>` : ''}
            </div>
            <div class="v-box" style="text-align:right">
              <div class="v-box-title">${isEn ? 'Original Stock Invoice' : 'মূল স্টক ইনভয়েস'}</div>
              <div class="v-party-name v-num" style="font-size:14px">${escapeHtml(voucher.invoiceNo)}</div>
              <div class="v-party-sub" style="color:${voucher.remainingDue <= 0 ? '#15803D' : '#B45309'};font-weight:700">${escapeHtml(statusLabel)}</div>
            </div>
          </div>

          <table class="v-table">
            <thead>
              <tr>
                <th class="center" style="width:46px">${isEn ? 'SL' : 'নং'}</th>
                <th>${isEn ? 'Particulars / Description' : 'বিবরণ'}</th>
                <th class="right" style="width:160px">${isEn ? 'Amount (BDT)' : 'টাকা'}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td class="center v-num">${isEn ? '1' : toBnDigits(1)}</td>
                <td>
                  <div style="font-weight:700">${isEn ? 'Supplier Due Payment' : 'সাপ্লায়ার বকেয়া পরিশোধ'} (${escapeHtml(voucher.invoiceNo)})</div>
                  ${voucher.productSummary ? `<div style="font-size:11.5px;color:#5A4044;margin-top:3px">${escapeHtml(voucher.productSummary)}</div>` : ''}
                </td>
                <td class="right v-num" style="font-weight:800">${escapeHtml(formatMoney(voucher.paidNow, displayLang))}</td>
              </tr>
              <tr>
                <td colspan="2" class="right" style="color:#5A4044">${isEn ? 'Total Stock Bill' : 'মোট স্টক বিল'}</td>
                <td class="right v-num" style="font-weight:700">${escapeHtml(formatMoney(voucher.totalBill, displayLang))}</td>
              </tr>
              <tr>
                <td colspan="2" class="right" style="color:#5A4044">${isEn ? 'Previously Paid' : 'পূর্বে পরিশোধিত'}</td>
                <td class="right v-num" style="font-weight:700">${escapeHtml(formatMoney(voucher.prevPaid, displayLang))}</td>
              </tr>
              <tr class="v-paid-row">
                <td colspan="2" class="right">${isEn ? 'Paid Now (This Voucher)' : 'এই ভাউচারে পরিশোধিত টাকা'}</td>
                <td class="right v-num">${escapeHtml(formatMoney(voucher.paidNow, displayLang))}</td>
              </tr>
              <tr class="v-rem-row">
                <td colspan="2" class="right" style="color:#4B393B">${isEn ? 'Remaining Due' : 'অবশিষ্ট বাকি'}</td>
                <td class="right v-num" style="color:${voucher.remainingDue > 0 ? '#DC2626' : '#15803D'}">
                  ${voucher.remainingDue <= 0 ? (isEn ? '৳0 (Fully Paid)' : '৳০ (সম্পূর্ণ পরিশোধ)') : escapeHtml(formatMoney(voucher.remainingDue, displayLang))}
                </td>
              </tr>
            </tbody>
          </table>

          <div class="v-words">
            <strong>${isEn ? 'In Words:' : 'কথায়:'}</strong> ${escapeHtml(wordsText)}
          </div>

          ${voucher.note ? `<div class="v-note"><strong>${isEn ? 'Note:' : 'নোট:'}</strong> ${escapeHtml(voucher.note)}</div>` : ''}

          <div class="v-signs">
            <div class="v-sign-line">${isEn ? 'Paid By' : 'প্রদানকারীর স্বাক্ষর'}</div>
            <div class="v-sign-line">${isEn ? 'Accountant / Cashier' : 'হিসাবরক্ষক / ক্যাশিয়ার'}</div>
            <div class="v-sign-line">${isEn ? 'Received By (Supplier)' : 'গ্রহণকারীর স্বাক্ষর'}</div>
          </div>
        </div>

        <div class="v-footer">
          <span>${escapeHtml(shopSettings.shopName)} · ${escapeHtml(voucher.voucherNo)}</span>
          <span>${isEn ? 'Printed' : 'তারিখ'}: ${escapeHtml(formattedDate)}</span>
        </div>
      </div>
    </div>
  `;

  return printHtmlDocument(voucher.voucherNo, `${buildBaseStyles(true)}\n${voucherStyles}`, body, {
    kind: 'cash-voucher',
    shopSettings,
    displayLang,
  });
}
