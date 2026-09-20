import { Product } from '../data/domain';
import { ProductRequestItem } from '../nlu/language-understanding';

export interface ProductResolutionResult {
  status: 'RESOLVED' | 'AMBIGUOUS' | 'NOT_FOUND';
  rawText: string;
  queryPhrase: string;
  product?: Product;
  quantity: number;
  candidates?: Product[];
  debugScoreTrace?: Array<{
    productId: string;
    productName: string;
    score: number;
    matchedCategory: boolean;
    categoryConflict: boolean;
    weakTokenOnly: boolean;
    reasons: string[];
  }>;
}

export class BusinessResolver {
  public static normalizeArabic(text: string): string {
    if (!text) return '';
    return text
      .trim()
      .toLowerCase()
      .replace(/[إأآا]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ؤ/g, 'و')
      .replace(/ئ/g, 'ي')
      .replace(/ة/g, 'ه')
      .replace(/[[\],.!؟?]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Authoritative Domain Categories
  public static CATEGORIES = [
    'عسل', 'سمن', 'بسكوت', 'عصير', 'رز', 'زيت', 'سكر', 'شاي', 'حليب', 'ماء', 'اناناس', 'تونة', 'تونه', 'دلسي'
  ];

  // Weak generic tokens that MUST NOT alone trigger candidate acceptance
  public static WEAK_GENERIC_TOKENS = [
    'ابو', 'أبو', 'كيلو', 'كجم', 'جرام', 'علبة', 'علبه', 'حبة', 'حبه', 'بكت', 'كرتون', '600', '100', 'حق', 'من', 'حقكم', 'الشيء', 'الشي'
  ];

  public static STOP_WORDS = [
    'أريد', 'اريد', 'اشتي', 'أشتي', 'اشتري', 'أشتري', 'بدنا', 'طلب', 'حط', 'أضف', 'اضف', 'ضيف', 'أبي', 'ابي', 'أبغى', 'ابغى',
    'هات', 'اعطني', 'أعطني', 'مرحبا', 'اهلين', 'سلام', 'الارخص', 'الأرخص', 'اللي', 'هل', 'عندكم', 'موجود', 'متوفر', 'واحد', 'اثنين', 'حبة', 'حبات'
  ];

  /**
   * Domain Synonym / Brand Keyword Normalization
   */
  public static getCanonicalDomainKeyword(normQuery: string): string | null {
    if (normQuery.includes('الماس') || (normQuery.includes('سمن') && !normQuery.includes('قمر'))) {
      return 'سمن الماس';
    }
    if (normQuery.includes('بسكوت ابو ولد') || normQuery.includes('ابو ولد')) {
      return 'بسكوت ابو ولد';
    }
    if (normQuery.includes('بسكريم')) {
      return 'بسكوت بسكريم كبير';
    }
    if (normQuery.includes('اناناس')) {
      return 'اناناس طازج';
    }
    if ((normQuery.includes('دلسي') || normQuery.includes('لسي') || normQuery.includes('ولسي')) && normQuery.includes('صغير')) {
      return 'دلسي صغير احمر';
    }
    if ((normQuery.includes('دلسي') || normQuery.includes('لسي') || normQuery.includes('ولسي')) && normQuery.includes('كبير')) {
      return 'دلسي كبير احمر';
    }
    if (normQuery.includes('عسل افريقيا') && normQuery.includes('وسط')) {
      return 'عسل افريقيا وسط';
    }
    if (normQuery.includes('عسل افريقيا') && (normQuery.includes('صغير') || normQuery.includes('صغيره'))) {
      return 'عسل افريقيا صغير';
    }
    if (normQuery.includes('سكر') || normQuery.includes('السعيد') || normQuery.includes('ابو كيلو')) {
      // Only map to sugar if user didn't request another category like honey ("عسل")!
      if (!normQuery.includes('عسل')) {
        return 'سكر السعيد ابو كيلو';
      }
    }
    return null;
  }

  /**
   * Semantic Scoring Engine: Evaluates candidate alignment, enforces category constraints,
   * penalizes category conflicts and weak-token-only matches.
   */
  public static scoreCandidate(
    queryPhrase: string,
    req: ProductRequestItem,
    product: Product
  ): {
    score: number;
    matchedCategory: boolean;
    categoryConflict: boolean;
    weakTokenOnly: boolean;
    reasons: string[];
  } {
    const normQuery = this.normalizeArabic(queryPhrase || req.queryPhrase || req.rawText);
    const normName = this.normalizeArabic(product.name);
    const reasons: string[] = [];
    let score = 0;

    // 0. Canonical domain keyword check
    const canonicalKey = this.getCanonicalDomainKeyword(normQuery);
    if (canonicalKey) {
      const canonicalNorm = this.normalizeArabic(canonicalKey);
      if (normName === canonicalNorm || normName.includes(canonicalNorm) || canonicalNorm.includes(normName)) {
        score += 80;
        reasons.push(`Canonical domain keyword match (+80): ${canonicalKey}`);
      }
    }

    // 1. Exact Match Check
    const cleanNormQuery = normQuery.replace(/^ال/, '');
    const cleanNormName = normName.replace(/^ال/, '');
    if (normName === normQuery || cleanNormName === cleanNormQuery) {
      score += 100;
      reasons.push('Exact match (+100)');
    }

    // 2. Category Constraint Check
    const reqCategory = req.category || this.CATEGORIES.find(c => normQuery.includes(c));
    const prodCategory = this.CATEGORIES.find(c => normName.includes(c));

    let matchedCategory = false;
    let categoryConflict = false;

    if (reqCategory) {
      if (prodCategory === reqCategory || normName.includes(reqCategory)) {
        matchedCategory = true;
        score += 50;
        reasons.push(`Category match (+50): ${reqCategory}`);
      } else if (prodCategory && prodCategory !== reqCategory) {
        categoryConflict = true;
        score -= 1000;
        reasons.push(`Category conflict (-1000): requested ${reqCategory}, candidate is ${prodCategory}`);
      }
    }

    // 3. Distinctive / Brand / Noun Token Matching
    const queryTokens = normQuery
      .split(/\s+/)
      .map(t => t.replace(/^ال/, '').replace(/^و/, ''))
      .filter(t => t.length >= 2 && !/^\d+$/.test(t) && !this.STOP_WORDS.includes(t));

    const prodTokens = normName
      .split(/\s+/)
      .map(t => t.replace(/^ال/, ''));

    let matchedStrongTokensCount = 0;
    let matchedWeakTokensCount = 0;

    for (const qToken of queryTokens) {
      const isWeak = this.WEAK_GENERIC_TOKENS.includes(qToken);
      const matchesProdToken = prodTokens.some(pToken =>
        pToken === qToken ||
        (qToken.length >= 3 && pToken.includes(qToken)) ||
        (pToken.length >= 3 && qToken.includes(pToken))
      );

      if (matchesProdToken) {
        if (isWeak) {
          matchedWeakTokensCount++;
          score += 5;
          reasons.push(`Weak token match (+5): ${qToken}`);
        } else {
          matchedStrongTokensCount++;
          score += 30;
          reasons.push(`Strong token match (+30): ${qToken}`);
        }
      }
    }

    // 4. Attribute Matching (Size & Color)
    const reqSize = req.size || (normQuery.includes('وسط') ? 'وسط' : normQuery.includes('صغير') ? 'صغير' : normQuery.includes('كبير') ? 'كبير' : undefined);
    if (reqSize) {
      if (normName.includes(reqSize)) {
        score += 25;
        reasons.push(`Size match (+25): ${reqSize}`);
      } else {
        score -= 20;
        reasons.push(`Size mismatch (-20): requested ${reqSize}`);
      }
    }

    const reqColor = req.color || (normQuery.includes('احمر') ? 'احمر' : normQuery.includes('اصفر') ? 'اصفر' : undefined);
    if (reqColor) {
      if (normName.includes(reqColor)) {
        score += 25;
        reasons.push(`Color match (+25): ${reqColor}`);
      } else {
        score -= 20;
        reasons.push(`Color mismatch (-20): requested ${reqColor}`);
      }
    }

    // 5. Check if ONLY Weak Tokens Matched
    const weakTokenOnly = matchedStrongTokensCount === 0 && matchedWeakTokensCount > 0 && !matchedCategory;
    if (weakTokenOnly) {
      score -= 500;
      reasons.push('Weak token only match penalty (-500)');
    }

    return {
      score,
      matchedCategory,
      categoryConflict,
      weakTokenOnly,
      reasons
    };
  }

  public static resolveSingleProduct(
    request: ProductRequestItem,
    catalog: Product[]
  ): ProductResolutionResult {
    const rawText = request.rawText || request.queryPhrase;
    const queryPhrase = request.queryPhrase || rawText;
    const normQuery = this.normalizeArabic(queryPhrase);
    const qty = request.quantity || 1;

    if (!catalog || catalog.length === 0) {
      return { status: 'NOT_FOUND', rawText, queryPhrase, quantity: qty };
    }

    // 0. Special Description Queries (e.g. "ينحط مع الرز")
    if (
      request.productDescription?.includes('ينحط مع الرز') ||
      normQuery.includes('ينحط مع الرز') ||
      normQuery.includes('مع الرز') ||
      normQuery.includes('ينطبخ مع')
    ) {
      const riceItems = catalog.filter(p => {
        const np = this.normalizeArabic(p.name);
        return np.includes('سمن') || np.includes('تونه') || np.includes('تونة');
      });

      if (riceItems.length > 0) {
        riceItems.sort((a, b) => a.price - b.price);
        return { status: 'RESOLVED', rawText, queryPhrase, product: riceItems[0], quantity: qty };
      }
    }

    // 1. Evaluate all candidates with Semantic Scoring Model
    const scoredList = catalog.map(prod => {
      const evalRes = this.scoreCandidate(queryPhrase, request, prod);
      return {
        product: prod,
        ...evalRes
      };
    });

    const debugTrace = scoredList.map(item => ({
      productId: item.product.id,
      productName: item.product.name,
      score: item.score,
      matchedCategory: item.matchedCategory,
      categoryConflict: item.categoryConflict,
      weakTokenOnly: item.weakTokenOnly,
      reasons: item.reasons
    }));

    // Filter out invalid candidates (category conflicts, weak token only, or negative scores)
    const validCandidates = scoredList.filter(item =>
      !item.categoryConflict &&
      !item.weakTokenOnly &&
      item.score >= 30
    );

    // Sort valid candidates by score descending
    validCandidates.sort((a, b) => b.score - a.score);

    // Decision Logic based on Scores & Confidence Policy
    if (validCandidates.length === 0) {
      const reqCategory = request.category || this.CATEGORIES.find(c => normQuery.includes(c));
      if (reqCategory) {
        const categoryCandidates = catalog.filter(p => this.normalizeArabic(p.name).includes(reqCategory));
        if (categoryCandidates.length > 1) {
          return {
            status: 'AMBIGUOUS',
            rawText,
            queryPhrase,
            candidates: categoryCandidates,
            quantity: qty,
            debugScoreTrace: debugTrace
          };
        } else if (categoryCandidates.length === 1) {
          return {
            status: 'RESOLVED',
            rawText,
            queryPhrase,
            product: categoryCandidates[0],
            quantity: qty,
            debugScoreTrace: debugTrace
          };
        }
      }
      return { status: 'NOT_FOUND', rawText, queryPhrase, quantity: qty, debugScoreTrace: debugTrace };
    }

    // Top Candidate vs. Runner Up
    const topScore = validCandidates[0].score;
    const topTierCandidates = validCandidates.filter(c => c.score >= topScore - 15);

    if (topTierCandidates.length === 1) {
      return {
        status: 'RESOLVED',
        rawText,
        queryPhrase,
        product: topTierCandidates[0].product,
        quantity: qty,
        debugScoreTrace: debugTrace
      };
    } else if (topTierCandidates.length > 1) {
      return {
        status: 'AMBIGUOUS',
        rawText,
        queryPhrase,
        candidates: topTierCandidates.map(c => c.product),
        quantity: qty,
        debugScoreTrace: debugTrace
      };
    }

    return { status: 'NOT_FOUND', rawText, queryPhrase, quantity: qty, debugScoreTrace: debugTrace };
  }

  /**
   * Resolve ordinal/demonstrative references against candidates/lastResultSet
   */
  public static resolveContextualReference(
    text: string,
    candidates: Product[]
  ): Product | undefined {
    if (!candidates || candidates.length === 0) return undefined;

    const norm = this.normalizeArabic(text);

    if (norm.includes('الارخص') || norm.includes('الأرخص') || norm.includes('ارخص واحد') || norm.includes('أرخص واحد')) {
      const sorted = [...candidates].sort((a, b) => a.price - b.price);
      return sorted[0];
    }

    if (norm.includes('الاول') || norm.includes('الأول') || norm === '1' || norm.includes('رقم 1')) {
      return candidates[0];
    }
    if (norm.includes('الثاني') || norm === '2' || norm.includes('رقم 2') || norm.includes('اثنان') || norm.includes('اثنين')) {
      return candidates[1] || candidates[0];
    }
    if (norm.includes('الثالث') || norm === '3' || norm.includes('رقم 3') || norm.includes('ثلاثة')) {
      return candidates[2] || candidates[candidates.length - 1];
    }
    if (norm.includes('الاخير') || norm.includes('الأخير')) {
      return candidates[candidates.length - 1];
    }
    if (norm.includes('هذا') || norm.includes('نفسه') || norm.includes('الاولاني')) {
      return candidates[0];
    }

    return undefined;
  }
}
