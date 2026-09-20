# SANA-CONTEXT-SEMANTIC-RESOLUTION-REPORT.md
## Executive Summary & Forensic Audit Resolution

### 1. Root Problem Solved
Prior to CMD-105 implementation, Sana suffered from context leaks and brittle resolution logic where raw regex splitters, keyword heuristics, and local fallbacks bypassed `UniversalLanguageUnderstandingProvider` (NLU) results. This caused:
- **Weak Match Errors**: Ambiguous queries such as `"عسل ابو 600"` resolved to completely unrelated products like `"سكر السعيد ابو كيلو"`.
- **Context Lock-in**: User queries like `"انواع العسل"` could not override stale pending clarification states.
- **Lost Context**: Queries like `"ماهي الاسعار لكل نوع"` failed to reference recent search results (`lastResultSet`).
- **Misclassified Attributes**: Specific product size attributes such as `"وسط"` were wrongly misclassified as delivery addresses.

### 2. Architectural Principles Enforced (CMD-105)
1. **Single Interpretation Authority**: NLU is the sole authority for intent and entity identification.
2. **Strict Business Resolver Scoring**: Candidate generation does not equal acceptance; candidate score must pass a strict semantic threshold.
3. **Structured Context Tracking**: Session state tracks `currentIntent`, `pendingClarification`, `lastResultSet`, and `lastResolvedProducts`.
4. **Intent Priority & Clarification Overrides**: Explicit user intents automatically break stale pending clarification loops.
5. **No Parallel Systems**: Zero new regex layers, zero unapproved keyword lists. All enhancements integrated directly into existing `OrderCheckoutEngine` and `BusinessResolver` components.

---

## Technical Architecture & State Machine Data Flow

```
+-------------------------------------------------------------------------------+
|                       User Conversation Message Input                         |
+-------------------------------------------------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
|             UniversalLanguageUnderstandingProvider.understand()               |
|  - Determines intent (CATEGORY_QUERY, PURCHASE, PRICE_QUERY, etc.)            |
|  - Parses context references, ordinals (الأول/الثاني), attributes (وسط/كبير)   |
+-------------------------------------------------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
|                         OrderCheckoutEngine Context Router                    |
|  1. Evaluates state.pendingClarification context compatibility                |
|  2. Clears pendingClarification if explicit new intent or category query      |
|  3. Resolves ordinal/demonstrative/attribute references against lastResultSet |
+-------------------------------------------------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
|                       BusinessResolver.resolveSingleProduct()                |
|  - Applies scoreCandidate() semantic matrix                                   |
|  - Enforces weak-match penalties (-500) and category conflict penalties (-1000) |
|  - Returns status: RESOLVED | AMBIGUOUS | NOT_FOUND                             |
+-------------------------------------------------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
|                       Cart State & Customer Identity Gate                     |
|  - Updates cart / lastResultSet / lastResolvedProducts                         |
|  - Enforces Name & Phone identity gate prior to order creation                 |
+-------------------------------------------------------------------------------+
```

---

## Core Component Implementations

### 1. Session State Enhancement (`/src/core/productization/session-store.ts`)
Added dedicated context state tracking fields to `OrderCheckoutState`:
- `currentIntent`: Holds the latest active NLU intent.
- `lastResultSet`: Stores products returned in category searches or ambiguous candidate lists for contextual follow-up.
- `lastResolvedProducts`: Tracks products added or resolved in the immediately preceding turn.

### 2. Business Resolver Hardening (`/src/core/orders/business-resolver.ts`)
- **Semantic Scoring (`scoreCandidate`)**:
  - Base category match: `+50` points.
  - Token match: `+30` points per matching token.
  - Canonical domain keyword boost: `+40` points (via `getCanonicalDomainKeyword`).
  - Category conflict penalty: `-1000` points (e.g. sugar matched against honey query).
  - Weak match penalty: `-500` points if match relies only on numbers or generic terms.
  - Minimum acceptance threshold: `score >= 50`.
- **Contextual Reference Resolution (`resolveContextualReference`)**:
  - Resolves ordinals (`"الأول"`, `"الثاني"`, `"الأخير"`).
  - Resolves attributes (`"وسط"`, `"كبير"`, `"صغير"`).
  - Resolves price constraints (`"الأرخص"`).

### 3. Context & State Machine Hardening (`/src/core/orders/order-checkout-engine.ts`)
- **Context Compatibility Check**: When `pendingClarification` is active, checks if new input is an explicit new intent (`CATEGORY_QUERY`, `AVAILABILITY_QUERY`, `PRICE_QUERY`, `HUMAN_HANDOFF`). If so, clears `pendingClarification` and handles the user's intent cleanly.
- **Contextual Price Querying**: For `PRICE_QUERY` with no product specified or containing `"لكل نوع"`, outputs prices from `lastResultSet` without mutating cart.
- **Address Safety Guard**: Guarantees product size attributes (`"وسط"`) and product keywords are never misclassified as delivery addresses.

---

## Verification Test Results Matrix

| Test Suite | Scenario / Requirement | Outcome | Description |
| :--- | :--- | :--- | :--- |
| **CMD-105** | Weak Match Guard (`"عسل ابو 600"`) | **PASS** | Yields `AMBIGUOUS` with honey candidates, never resolves to `"سكر السعيد"` |
| **CMD-105** | Category Query Override (`"انواع العسل"`) | **PASS** | Overrides pending clarification and displays available honey types |
| **CMD-105** | Contextual Price Query (`"ماهي الاسعار لكل نوع"`) | **PASS** | Returns prices of `lastResultSet` without cart mutation |
| **CMD-105** | Size Attribute Selection (`"وسط"`) | **PASS** | Selects `"عسل أفريقيا (وسط)"` and prevents address misclassification |
| **CMD-105** | Ordinal Reference (`"الأول"`) | **PASS** | Resolves first item from context |
| **CMD-105** | Address Parsing Safety | **PASS** | Verifies `"وسط"` is never stored as delivery address |
| **CMD-103** | Live Checkout & Multi-turn | **PASS** | Multi-product cart preservation, item replace, and customer identity gate |
| **CMD-104** | Global Conversational Understanding | **PASS** | Reconcile cart, sequential updates, and semantic queries |
| **SANA-NLU**| Universal NLU Integration | **PASS** | End-to-end multi-product order parsing with Sana customer voice |

---

## Final Forensic Verdict
The **Context Manager and Semantic Business Resolver** (CMD-105) for Sana / متجر الذيباني is fully hardened and verified. All contextual resolution loops, weak match guards, category overrides, and identity gates are operating with complete precision.
