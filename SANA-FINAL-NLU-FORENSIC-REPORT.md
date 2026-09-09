# SANA-FINAL-NLU-FORENSIC-REPORT.md
## Forensic Diagnosis: Sana NLU vs. Execution Engine Pipeline

---

### 1. Actual Production Message Path

When a message is received by `OrderCheckoutEngine.handleCheckoutMessage(userText, session, context)`:
1. `UniversalLanguageUnderstandingProvider.understand(userText, context)` is invoked to produce `nluResult`.
2. `nluResult` intent and confidence are logged to `console.log`.
3. `OrderCheckoutEngine` evaluates `nluResult.intent` **only** for `HUMAN_HANDOFF` and `PAYMENT_INFO_QUERY` guard checks.
4. For all cart operations, item additions, item removals, price queries, availability queries, and address/payment extractions, **`nluResult.productRequests` and structured entities are completely ignored**.
5. `OrderCheckoutEngine` re-reads the raw string `userText` and executes a secondary pipeline of regexes and string matching:
   - `splitUserTextIntoItemPhrases(userText)`
   - `resolveSingleProductItem(segment, catalog)`
   - `normalizeArabic(userText)`
   - Hardcoded keyword arrays (`isPurchaseTrigger`, `questionTokens`, `stopWords`, `categoryKeywords`)

---

### 2. Real NLU Output

For the message:
`"اشتي عسل افريقيا وسط و1 بسكوت ابو ولد وحبه دلسي احمر كبير"`

`UniversalLanguageUnderstandingProvider.understand()` produces the following actual `StructuredIntent`:

```json
{
  "intent": "PURCHASE",
  "confidence": 0.90,
  "productRequests": [
    {
      "rawText": "عسل افريقيا وسط",
      "queryPhrase": "عسل افريقيا وسط",
      "quantity": 1,
      "unit": undefined
    },
    {
      "rawText": "1 بسكوت ابو ولد",
      "queryPhrase": "بسكوت ابو ولد",
      "quantity": 1,
      "unit": undefined
    },
    {
      "rawText": "حبه دلسي احمر كبير",
      "queryPhrase": "دلسي احمر كبير",
      "quantity": 1,
      "unit": undefined
    }
  ],
  "cartOperation": "ADD",
  "quantity": undefined,
  "unit": undefined,
  "brand": undefined,
  "size": undefined,
  "color": undefined,
  "category": undefined,
  "reference": undefined,
  "payment": undefined,
  "address": undefined,
  "confirmation": undefined,
  "contextReference": undefined
}
```

---

### 3. NLU → Engine Handoff

- **Destination**: The output `nluResult` is returned to `OrderCheckoutEngine.handleCheckoutMessage()` at line 219 (`src/core/orders/order-checkout-engine.ts`).
- **Function**: `OrderCheckoutEngine.handleCheckoutMessage(userText, session, context)`.
- **Usage**: `OrderCheckoutEngine` **does NOT use `nluResult.productRequests` as-is**. It discards the parsed entities and re-runs raw-text parsers.
- **Execution Order in Engine**:
  1. `nluProvider.understand(text)` -> returns `nluResult`.
  2. `HUMAN_HANDOFF` intent check (line 230).
  3. `state.pendingClarification` resolution check (line 248).
  4. Order status & explicit `ORD-` ID matching (line 319).
  5. Identity capture for phone and customer name (line 383).
  6. Short confirmation check (line 468).
  7. Active checkout context & payment/address parsing (line 658).
  8. Informational query checks (price/availability/category) via raw text regexes (line 736).
  9. `isPurchaseTrigger` regex check on raw text (line 828).
  10. `splitUserTextIntoItemPhrases(rawText)` on raw user text (line 948).
  11. `resolveSingleProductItem(segment, catalog)` on each segment (line 956).
  12. `normalizeArabic()` and stop-word/category token filtering (line 1143).

---

### 4. Product Request Loss

For `"اشتي عسل افريقيا وسط و1 بسكوت ابو ولد وحبه دلسي احمر كبير"`:

| Product Item | Point of Loss / Distortion | Cause |
| :--- | :--- | :--- |
| **عسل أفريقيا وسط** | `resolveSingleProductItem` (Line 1199) | `cleanQuery` ("عسل افريقيا وسط") contains the category keyword `"عسل"`. Because multiple honey items exist in the catalog, `isGenericCategoryQuery` evaluates to `true` and line 1200 immediately returns `status: 'AMBIGUOUS'` **before** checking whether "وسط" uniquely matches `عسل أفريقيا (وسط)`. In the Engine loop (Line 967), because "بسكوت ابو ولد" was successfully resolved, `addedProducts.length > 0`, causing the engine to skip storing `pendingClarification` and drop "عسل أفريقيا وسط" from cart mutation. |
| **بسكوت أبو ولد** | Resolved & Added | Matches catalog item `بسكوت ابو ولد` cleanly. Added to cart. |
| **دلسي أحمر كبير** | `resolveSingleProductItem` (Line 1240) | The phrase `"دلسي احمر كبير"` fails exact token order matching against catalog item `"دلسي كبير احمر"`. Token matching returns `status: 'NOT_FOUND'`, placing it in `notFoundItems` and excluding it from cart mutation. |

---

### 5. Category Query Failure

For `"هل يوجد لديكم عصير"`:
- **NLU intent**: `AVAILABILITY_QUERY` (confidence: 0.95).
- **NLU entity**: `productRequests: [{ rawText: "عصير", queryPhrase: "عصير", quantity: 1 }]`.
- **Engine interpretation**: Discards NLU intent. Checks raw text against `isAvailabilityQuery` (Line 783). Calls `splitUserTextIntoItemPhrases("هل يوجد لديكم عصير")` -> segment `"عصير"`. Passes `"عصير"` to `resolveSingleProductItem()`.
- **Business search**: Searches catalog for products named `"عصير"`. Catalog contains 0 items named `"عصير"`. `resolveSingleProductItem` returns `NOT_FOUND`.
- **Root Cause**: Engine route for category availability (`isCategoryQuery`, Line 784) requires specific trigger keywords like `"أنواع"`, `"اصناف"`, `"منتجات"`, `"ما عندكم"`. Since `"هل يوجد لديكم عصير"` lacks these exact phrases, Engine treats `"عصير"` as a single product lookup, returning `"عذراً، هذا المنتج غير متوفر حالياً في متجر الذيباني."`

---

### 6. Pending Clarification Failure

When Sana responds: `"تتوفر عدة أنواع من عسل أفريقيا..."` while adding `"بسكوت ابو ولد"`:
- **Stored in `state`**:
  - `pendingClarification`: `undefined` (**CRITICAL BUG at Line 967**: `state.pendingClarification` is ONLY set if `addedProducts.length === 0`. When another item in the multi-item order succeeds, `pendingClarification` is NEVER saved to session state!).
  - `target`: `undefined`
  - `candidateIds`: `[]`
  - `expectedAttribute`: `undefined`
  - `current checkout step`: `'AWAITING_ADDRESS_AND_PAYMENT'`

When user replies: `"وسط"`
- **NLU result**: `PURCHASE` or `UNKNOWN` (productRequests: `[{ queryPhrase: 'وسط' }]`).
- **State before**: `step = 'AWAITING_ADDRESS_AND_PAYMENT'`, `cart = [{ productName: 'بسكوت ابو ولد' }]`, `pendingClarification = undefined`.
- **State after**: `step = 'AWAITING_ADDRESS_AND_PAYMENT'`, `deliveryAddress = 'وسط'`.
- **Selected interpretation**: Address Extraction Fallback (Line 693 / 702).
- **Action**: `state.deliveryAddress = 'وسط'`.
- **Root Cause**: Because `pendingClarification` was omitted when `addedProducts.length > 0`, Section 0.1 (`Pending Clarification Resolution`) was skipped on the next turn. The execution fell through to Section 6 (`Active Checkout Context & Address / Payment Parsing`), which interpreted the unhandled string `"وسط"` as the delivery address.

---

### 7. Raw Text Reinterpretation

**YES.**
- **File**: `/src/core/orders/order-checkout-engine.ts`
- **Function**: `OrderCheckoutEngine.handleCheckoutMessage()`
- **Details**: After calling `this.nluProvider.understand(text)` at Line 219, `OrderCheckoutEngine` bypasses `nluResult.productRequests`, `nluResult.cartOperation`, `nluResult.address`, and `nluResult.paymentRequest`. It re-parses the raw user text using `splitUserTextIntoItemPhrases()`, `resolveSingleProductItem()`, `extractAddressText()`, `resolvePaymentMethod()`, and custom regex arrays throughout lines 658–1032.

---

### 8. Action Authority

- **Authority Model**: **B / C (Raw Text Dominant / Multiple Interpretation Paths)**.
- **Implementation**: `OrderCheckoutEngine` executes cart mutations, address parsing, payment resolution, and product matching strictly from **raw text regexes**. `nluResult` is used primarily as a logger and for `HUMAN_HANDOFF`.

---

### 9. Observability

- **Current State**: `console.log` records high-level `Production NLU Trace` (intent, confidence, step, cart count) and `ActionGuard` evaluation.
- **Trace Gaps**:
  - `nluResult.productRequests` items and quantities are NOT printed in the trace logs.
  - Intermediate candidate lists inside `resolveSingleProductItem` are NOT logged.
  - Cart mutation events (added/removed product IDs) are NOT logged in structured format.

---

### 10. Test Validity

Tests `CMD-102`, `CMD-103`, and `CMD-104`:
- **Call NLU actually?**: YES. They instantiate `UniversalLanguageUnderstandingProvider` and invoke `OrderCheckoutEngine.handleCheckoutMessage()`, which executes `nluProvider.understand()`.
- **Pass NLU result to Engine?**: YES, `handleCheckoutMessage()` receives the NLU output, but as shown in Section 7, the engine bypasses `nluResult.productRequests` and evaluates raw text regexes.
- **Use mock/fixed catalog?**: YES. `mockCatalog` is passed as an in-memory array supplier.
- **Use mock order store?**: YES. `mockOrderStore` is passed with mock functions (`vi.fn()`).

---

### 11. Exact Root Cause

1. **Dual Interpretation Architecture**: `UniversalLanguageUnderstandingProvider` structures the user message, but `OrderCheckoutEngine` ignores the structured entities and re-parses raw text through custom regexes.
2. **Category Ambiguity Premature Exit**: In `resolveSingleProductItem()` (Line 1199), any query containing a category keyword (e.g. `"عسل"`) returns `AMBIGUOUS` immediately if `candidates.length > 1`, without checking if attribute words (e.g. `"وسط"`) resolve to a unique candidate.
3. **Lost Clarification State in Multi-Item Orders**: In `OrderCheckoutEngine` (Line 967), `state.pendingClarification` is ONLY saved if `addedProducts.length === 0`. If one item succeeds, ambiguous items are dropped and `pendingClarification` is left `undefined`, causing subsequent clarification responses (e.g. `"وسط"`) to fall through into address parsing.

---

### 12. Minimal Corrective Architecture

1. **Single Source of Truth for Intent & Entities**: Pass `nluResult.productRequests` directly into product resolution instead of re-splitting raw text via `splitUserTextIntoItemPhrases()`.
2. **Attribute-Aware Candidate Matching**: In `resolveSingleProductItem()`, evaluate attribute matches (`"وسط"`, `"كبير"`, `"احمر"`) before triggering the generic category ambiguity rule.
3. **Always Store Pending Clarification**: In `OrderCheckoutEngine`, record `state.pendingClarification` whenever any item in a multi-item request is ambiguous, regardless of whether other items in the same turn were resolved.

---

## FINAL VERDICT

DIAGNOSED — MULTIPLE INTERPRETATION PATHS
