// Voice command parser: turns a transcript into a structured "create group + add people" draft.
// Handles English and common Tanglish (romanised Tamil + English) phrasing. Rule-based, no network.
(function (global) {
  const SUFFIX = "(?:a|ah|ai|um|ya|va|yum|vum|yai|vai)"; // Tanglish case endings: "Venkat-a", "Priya-vum"
  const STOP_NAMES = new Set(["", "a", "an", "the", "and", "with", "add", "for", "to", "it", "this", "that", "called", "named",
    "new", "one", "group", "create", "please", "name", "members", "people", "friends", "pannu", "oru"]);
  const NOT_PEOPLE = new Set(["me", "myself", "i", "you", "us", "we", "everyone", "everybody", "them", "all", "all of them",
    "naan", "nan", "ennai", "enna", "yourself"]);

  const clean = s => String(s || "").replace(/[“”"«»]/g, "").replace(/\s+/g, " ").trim();
  const titleCase = s => s.replace(/[A-Za-z][A-Za-z'’]*/g, w =>
    w.length > 1 && w === w.toUpperCase() ? w : w[0].toUpperCase() + w.slice(1).toLowerCase());

  function cleanGroupName(raw) {
    let s = clean(raw).replace(/^[\s,.:;!?-]+|[\s,.:;!?-]+$/g, "");
    let prev;
    do { prev = s; s = s.replace(/^(?:please|hey|ok(?:ay)?|so|just|a|an|the|new|one|my|our|oru|puthu|pudhu)\s+/i, ""); } while (s !== prev);
    s = s.replace(/\s+(?:group|grp)$/i, "").replace(/-\s*$/, "").trim();
    const words = s.split(" ");
    if (words.length > 5) s = words.slice(-5).join(" ");
    return STOP_NAMES.has(s.toLowerCase()) ? "" : titleCase(s);
  }

  function findGroupName(t) {
    const boundary = String.raw`(?=\s*(?:[,.;!?]|\band\b|\b(?:add|adding|with|including|include|having|members?|people|friends)\b|$))`;
    const patterns = [
      // "... group called Goa Trip ...", "... named Goa Trip", "name it Goa Trip"
      new RegExp(String.raw`\b(?:called|named|name\s+(?:it|as|is)|titled|with\s+(?:the\s+)?name)\s+(.+?)` + boundary, "i"),
      // "Create Kochi Trip group ...", "Make a new Office Lunch group"
      /\b(?:create|make|start|form|set\s?up|open|build)\s+(.+?)\s+(?:group|grp)\b/i,
      // Tanglish: "Kochi Trip group create pannu", "Kochi Trip nu oru group create pannu"
      new RegExp(String.raw`(?:^|[,.;!?]\s*)(.+?)\s+(?:(?:nu|nnu|enra|engira|ngra|ngira|endru)\s+)?(?:oru\s+)?(?:new\s+|puthu\s+|pudhu\s+)?(?:group|grp)\s*(?:-?\s*${SUFFIX})?\s+(?:create|start|open|form|make|ready)`, "i"),
      // "Create a group Goa Trip and add ...", "new group for Goa trip"
      new RegExp(String.raw`\b(?:group|grp)\s+(?:for\s+|of\s+)?(.+?)` + boundary, "i"),
    ];
    for (const re of patterns) {
      const m = t.match(re);
      const name = m && cleanGroupName(m[1]);
      if (name) return name;
    }
    return "";
  }

  function splitNames(raw) {
    const parts = clean(raw)
      .split(/\s*(?:,|&|\+|;|\band\b|\balso\b|\bplus\b|\bmattrum\b|\bmatrum\b)\s*/i)
      .flatMap(p => {
        const words = p.trim().split(/\s+/).filter(Boolean);
        return words.length > 2 ? words : [p]; // "Karthi Priya Venkat" with no commas -> 3 names
      });
    const seen = new Set();
    const names = [];
    for (let p of parts) {
      p = p.replace(/[.!?:;]+$/g, "").trim()
        .replace(new RegExp(String.raw`[-\s]+${SUFFIX}$`, "i"), "")
        .replace(/^(?:my\s+)?(?:friends?|mr\.?|mrs\.?|ms\.?|the)\s+/i, "")
        .replace(/\s+(?:too|also|as well)$/i, "")
        .trim();
      const key = p.toLowerCase();
      if (!p || NOT_PEOPLE.has(key) || STOP_NAMES.has(key) || !/[A-Za-z஀-௿]/.test(p) || seen.has(key)) continue;
      seen.add(key);
      names.push(titleCase(p));
    }
    return names;
  }

  function findPeople(t) {
    const end = String.raw`(?=\s*(?:\b(?:to|in|into|inside)\s+(?:this|the|that|it|my|our|same|him|her)\b|\bas\s+(?:members?|people|friends)\b|\b(?:in|to|into)\s+it\b|\bthere\b|[.;!?]|$))`;
    // English: "add Karthi, Priya and Venkat to this group" (all "add ..." phrases are combined)
    const addRe = new RegExp(String.raw`\b(?:add|adding|invite|include|including|put)\s+(.+?)` + end, "gi");
    let found = [...t.matchAll(addRe)].map(m => m[1])
      .filter(s => !/^(?:pannu|panni|pannunga)\b/i.test(s)); // "add pannu" is Tanglish, handled below
    if (!found.length) {
      const withRe = new RegExp(String.raw`\b(?:with|along\s+with|members?(?:\s+(?:are|is))?|people(?:\s+are)?)\s+(?!(?:the\s+)?name\b)(.+?)` + end, "i");
      const m = t.match(withRe);
      if (m) found = [m[1]];
    }
    // Tanglish: "Karthi, Priya, Venkat-a add pannu", "Karthi Priya-vum serthu vidu"
    const tangRe = new RegExp(String.raw`([^.;!?]+?)\s*(?:-?\s*${SUFFIX})?\s+(?:add|serthu|sethu|seru|include)\s*(?:pannu|panni|pannunga|pannuga|pannidu|panniru|pannu da|vidu|vudu)\b`, "gi");
    for (const m of t.matchAll(tangRe)) {
      // keep only the clause after any "... group create pannu," prefix
      const clause = m[1].split(/\b(?:pannu|panni|pannunga|pannuga|create|start|group|grp)\b[,.]?/i).pop();
      if (clause.trim()) found.push(clause);
    }
    return splitNames(found.join(", "));
  }

  const GROUP_WORD = /\b(?:group|grp)\b|குழு|க்ரூப்|குரூப்/i;
  const CREATE_WORD = /\b(?:create|make|start|form|set\s?up|open|build|new)\b|உருவாக்|ஆரம்பி/i;
  const EXPENSE_WORD = /₹|\b(?:rs\.?|rupees?|inr|expense|spent|spend|paid|pay|split|bill|cost|amount)\b/i;

  /** Returns {intent:"create-group", groupName, people[]} or null when it isn't a create-group command. */
  function parseCreateGroup(transcript) {
    const t = clean(transcript);
    if (!t || !GROUP_WORD.test(t) || !CREATE_WORD.test(t) || EXPENSE_WORD.test(t)) return null;
    return { intent: "create-group", groupName: findGroupName(t), people: findPeople(t) };
  }

  // ---------------------------------------------------------------------------------------------
  // Add expense: "Add dinner expense of Rs. 2,000 to the Kochi Trip group. I paid, split equally."
  // ---------------------------------------------------------------------------------------------
  const NUM_WORDS = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
    twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const SCALE_WORDS = { thousand: 1000, k: 1000, lakh: 100000, lakhs: 100000, lac: 100000, lacs: 100000 };
  const CURRENCY_WORD = String.raw`(?:rupees?|rs\.?|inr|bucks|rubai|roobai|rubaai|ruba|rupai|ruvaa?|ruva)`;
  const NUMBER_WORD = String.raw`(?:${Object.keys(NUM_WORDS).join("|")}|hundred|thousand|lakhs?|lacs?|and)`;

  function wordsToNumber(s) {
    let total = 0, cur = 0, found = false;
    for (const w of s.toLowerCase().split(/[\s-]+/).filter(Boolean)) {
      if (w === "and") continue;
      if (w in NUM_WORDS) { cur += NUM_WORDS[w]; found = true; }
      else if (w === "hundred") { cur = (cur || 1) * 100; found = true; }
      else if (w in SCALE_WORDS) { total += (cur || 1) * SCALE_WORDS[w]; cur = 0; found = true; }
      else return null;
    }
    return found ? total + cur : null;
  }
  const toAmount = (num, scale) => {
    const n = parseFloat(String(num).replace(/,/g, ""));
    if (!isFinite(n)) return null;
    return Math.round(n * (scale ? SCALE_WORDS[scale.toLowerCase()] || 1 : 1) * 100) / 100;
  };

  function findAmount(t) {
    const num = String.raw`(\d[\d,]*(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?)?\b`;
    const patterns = [
      new RegExp(String.raw`(?:₹|\brs\.?|\binr)\s*` + num, "i"),                       // Rs. 2,000 / ₹2000 / Rs 2k
      new RegExp(num + String.raw`\s*` + CURRENCY_WORD + String.raw`(?![a-z])`, "i"),   // 2000 rupees / 2k rubai
      new RegExp(String.raw`\b(?:of|for|amount|spent|paid|pay|cost|costs|total|worth)\s+(?:is\s+|was\s+)?` + num, "i"),
    ];
    for (const re of patterns) {
      const m = t.match(re);
      if (m) { const a = toAmount(m[1], m[2]); if (a > 0) return a; }
    }
    const words = t.match(new RegExp(String.raw`\b((?:${NUMBER_WORD}[\s-]+)*${NUMBER_WORD})\s+` + CURRENCY_WORD + String.raw`(?![a-z])`, "i"));
    if (words) { const a = wordsToNumber(words[1]); if (a > 0) return a; }
    // Last resort: a bare number that isn't a head-count, date or time.
    const bare = t.match(/(?:^|\s)(\d[\d,]*(?:\.\d+)?)\s*(k)?\b(?!\s*(?:members?|people|persons?|friends|days?|nights?|st|nd|rd|th|am|pm|o'?clock|:))/i);
    if (bare) { const a = toAmount(bare[1], bare[2]); if (a >= 10) return a; }
    return null;
  }

  const CATEGORIES = [
    ["Food", /\b(?:dinner|lunch|breakfast|brunch|food|snacks?|coffee|tea|chai|juice|restaurant|hotel food|biryani|meals?|pizza|burger|dosa|idli|parotta|sapadu|saapadu|tiffin|dessert|ice ?cream|drinks?|beer)\b/i],
    ["Travel", /\b(?:taxi|cab|uber|ola|rapido|auto|bus|train|flight|air ?ticket|fuel|petrol|diesel|toll|parking|travel|ride|car rent(?:al)?|bike rent(?:al)?|metro)\b/i],
    ["Stay", /\b(?:hotel|room|stay|airbnb|resort|homestay|hostel|lodge|accommodation|houseboat)\b/i],
    ["Groceries", /\b(?:grocer(?:y|ies)|vegetables?|veggies|fruits?|milk|supermarket|provisions?)\b/i],
    ["Entertainment", /\b(?:movie|cinema|tickets?|entry|show|concert|game|boating|park|museum|safari)\b/i],
    ["Shopping", /\b(?:shopping|clothes|dress|shoes|gift|souvenirs?)\b/i],
    ["Bills", /\b(?:rent|electricity|current bill|wifi|internet|water bill|gas|recharge|maintenance)\b/i],
  ];
  const categoryFor = s => (CATEGORIES.find(([, re]) => re.test(s)) || ["General"])[0];

  function cleanDescription(raw) {
    let s = clean(raw).replace(/[,.;!?]+$/g, "")
      .replace(/(?:₹|\brs\.?|\binr)\s*[\d,.]+\s*k?/gi, "").replace(/\b\d[\d,.]*\s*(?:k|rupees?)?\b/gi, "")
      .replace(/^(?:an?|the|my|our|one|new|some)\s+/i, "").replace(/\s+(?:expense|expenses|bill|cost|charges?)$/i, "").trim();
    if (!s || /\b(?:group|grp|expense)\b/i.test(s) || s.split(" ").length > 4 || STOP_NAMES.has(s.toLowerCase())) return "";
    return s[0].toUpperCase() + s.slice(1);
  }

  function findDescription(t, groupName) {
    const notGroup = s => !groupName || !s.toLowerCase().includes(groupName.toLowerCase());
    const patterns = [
      /\b(?:add|added|adding|record|log|put|enter)\s+(?:an?\s+|the\s+|my\s+|our\s+)?(.+?)\s+(?:expense|expenses|bill|cost|charges?)\b/i,
      /\b(?:expense|bill)\s+(?:for|of)\s+(?!(?:rs\b|₹|inr\b|\d))(.+?)(?=\s+(?:of|for|to|in|worth|rs|₹|paid|and|at|on)\b|[,.;]|$)/i,
      /\b(?:spent|paid|pay|spend)\b(?:[^,.;]|\.(?=\d))*?\b(?:for|on)\s+(?:the\s+|a\s+|an\s+|our\s+)?(.+?)(?=\s+(?:of|to|in|worth|rs|₹|and|at|yesterday|today|for)\b|[,.;]|$)/i,
      /\b(.+?)\s+(?:expense|bill)\s+(?:of|for)\b/i,
      new RegExp(String.raw`\b([a-z]+)\s*-?\s*(?:ku|kku|kkaga|kaga)\s+(?:\d|₹|rs)`, "i"),  // Tanglish: "dinner-ku 2000"
    ];
    for (const re of patterns) {
      const m = t.match(re);
      const d = m && notGroup(m[1]) && cleanDescription(m[1]);
      if (d) return d;
    }
    const rest = withoutGroupName(t, groupName);
    const cat = CATEGORIES.find(([, re]) => re.test(rest));
    if (cat) return rest.match(cat[1])[0].replace(/^./, c => c.toUpperCase());
    return "";
  }

  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Group names like "Office Lunch" must not decide the description/category.
  const withoutGroupName = (t, name) => name ? t.replace(new RegExp(escapeRe(name), "ig"), " ") : t;
  function findExpenseGroup(t, groups) {
    // 1) an existing group named in the sentence (longest name wins)
    const named = groups.filter(g => new RegExp(String.raw`\b${escapeRe(g.name)}\b`, "i").test(t))
      .sort((a, b) => b.name.length - a.name.length)[0];
    if (named) return named.name;
    // 2) "... to the Goa Trip group", Tanglish "Goa Trip group-la"
    const m = t.match(/\b(?:to|in|into|for|under|on)\s+(?:the\s+|my\s+|our\s+)?(.+?)\s+(?:group|grp)\b/i)
      || t.match(new RegExp(String.raw`(?:^|[,.;]\s*)(.+?)\s+(?:group|grp)\s*-?\s*(?:la|le|ku|kku|il|lla)\b`, "i"));
    if (m) {
      const name = cleanGroupName(m[1].split(/\s+/).slice(-4).join(" "));
      const match = groups.find(g => g.name.toLowerCase() === name.toLowerCase());
      return match ? match.name : name;
    }
    // 3) only one group exists
    return groups.length === 1 ? groups[0].name : "";
  }

  function findPayer(t, members) {
    if (/\b(?:i|we)\s+(?:have\s+|had\s+|already\s+|just\s+)?(?:paid|spent|pay|gave|covered)\b|\bpaid\s+by\s+(?:me|myself)\b|\bmy\s+(?:treat|card)\b|\b(?:naan|nan|na)\b[^.]*\b(?:pay\s+pann|kuduth|koduth|kattin|paid)/i.test(t)) return "You";
    const m = t.match(/\bpaid\s+by\s+([A-Za-z]+(?:\s+[A-Z][a-z]+)?)/i)
      || t.match(/\b([A-Z][a-z]+)\s+(?:has\s+|had\s+|already\s+)?(?:paid|covered|spent)\b/)
      // Tanglish "Karthi pay pannan" (Whisper may spell the verb pannan / pandan / panninaan / kuduthan ...)
      || t.match(/\b([A-Za-z]+)\s+(?:pay|paid)\s+(?:pann\w*|pand\w*|kuduth\w*|koduth\w*|kattin\w*)\b/i);
    if (m && !/^(?:i|we|you|me)$/i.test(m[1])) {
      const name = m[1].trim();
      const member = (members || []).find(x => x.toLowerCase() === name.toLowerCase() || x.toLowerCase().split(" ")[0] === name.toLowerCase());
      return member || titleCase(name);
    }
    return "You";
  }

  const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
  const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  function findDateLabel(t) {
    if (/\b(?:day before yesterday|munthanaal|mundhanaal)\b/i.test(t)) return "Day before yesterday";
    if (/\b(?:yesterday|last night|nethu|nethiku|nettu|neththu)\b/i.test(t)) return "Yesterday";
    const wd = t.match(/\b(?:on|last|this)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i);
    if (wd) return titleCase(wd[1]);
    const d1 = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4}))?/i);
    if (d1) return `${+d1[1]} ${titleCase(d1[2])}${d1[3] ? " " + d1[3] : ""}`;
    const d2 = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/i);
    if (d2) return `${+d2[2]} ${titleCase(d2[1])}${d2[3] ? " " + d2[3] : ""}`;
    return "Today";
  }

  /** Turns a date label ("Today", "Yesterday", "Monday", "5 Dec", "05/12/2026") into "5 Dec 2026". */
  function resolveDate(label, now = new Date()) {
    const s = clean(label).toLowerCase();
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const fmt = d => `${d.getDate()} ${titleCase(MONTHS[d.getMonth()])} ${d.getFullYear()}`;
    const back = n => { const d = new Date(day); d.setDate(d.getDate() - n); return d; };
    if (!s || s === "today") return fmt(day);
    if (s === "yesterday") return fmt(back(1));
    if (s === "day before yesterday") return fmt(back(2));
    const wi = WEEKDAYS.indexOf(s);
    if (wi >= 0) return fmt(back((day.getDay() - wi + 7) % 7)); // most recent such day (today if it matches)
    let m = s.match(/^(\d{1,2})\s+([a-z]{3})[a-z]*(?:\s+(\d{4}))?$/) || s.match(/^([a-z]{3})[a-z]*\s+(\d{1,2})(?:,?\s+(\d{4}))?$/);
    if (m) {
      const [dd, mon] = /^\d/.test(m[1]) ? [+m[1], m[2]] : [+m[2], m[1]];
      const mi = MONTHS.indexOf(mon);
      if (mi >= 0) {
        let d = new Date(m[3] ? +m[3] : day.getFullYear(), mi, dd);
        if (!m[3] && d > day) d.setFullYear(d.getFullYear() - 1); // "5 Dec" said in January means last December
        return fmt(d);
      }
    }
    m = s.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/); // Indian order: dd/mm/yyyy
    if (m) {
      const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : day.getFullYear();
      return fmt(new Date(y, +m[2] - 1, +m[1]));
    }
    return clean(label);
  }

  const EXPENSE_INTENT = /\b(?:expense|expenses|spent|spend|paid|pay|bill|cost|split|owe|treat)\b|₹|\brs\.?\s*\d|\d\s*(?:rupees?|rubai|roobai)\b/i;

  /**
   * Returns {intent:"add-expense", description, groupName, paidBy, split, date, category, amount} or null.
   * `groups` = [{name, members}] so group and payer names can be matched to existing data.
   */
  function parseAddExpense(transcript, groups = []) {
    const t = clean(transcript);
    if (!t || !EXPENSE_INTENT.test(t)) return null;
    const amount = findAmount(t);
    const groupName = findExpenseGroup(t, groups);
    const group = groups.find(g => g.name.toLowerCase() === groupName.toLowerCase());
    const description = findDescription(t, groupName);
    if (amount == null && !description) return null;
    return {
      intent: "add-expense",
      description,
      groupName,
      paidBy: findPayer(t, group && group.members),
      split: "Equally",
      date: findDateLabel(t),
      category: description && categoryFor(description) !== "General" ? categoryFor(description) : categoryFor(withoutGroupName(t, groupName)),
      amount,
    };
  }

  global.SplitByVoiceParser = { parseCreateGroup, parseAddExpense, resolveDate };
})(typeof window !== "undefined" ? window : globalThis);
