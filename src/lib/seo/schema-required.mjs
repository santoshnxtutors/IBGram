/**
 * Required JSON-LD properties, per Google's rich-result documentation.
 *
 * Plain ESM with no dependencies, deliberately: `scripts/seo/build-seo-graph.mjs`
 * runs on the VPS under bare Node 20 (no TypeScript) and imports this file to
 * check every page it crawls. The tests import the same file, so the rules the
 * tests exercise are the rules the crawl applies. Same arrangement as
 * `src/lib/platform/agent-policy.mjs`.
 *
 * Only the types this site actually emits are checked. A type with no rule
 * here is not "valid", it is unchecked.
 *
 *   FAQPage         mainEntity[] of Question, each with name + acceptedAnswer.text
 *   BreadcrumbList  itemListElement[] of ListItem, each with position + name,
 *                   and item on every element except the last
 *   LocalBusiness   name + address
 *   Course          name + description
 *   JobPosting      title, description, datePosted, hiringOrganization, and
 *                   jobLocation unless it is a TELECOMMUTE job with
 *                   applicantLocationRequirements
 *   Product         name + one of offers, review, aggregateRating
 *   Person, Service name. Google has no rich result for either, so this is the
 *                   schema.org floor: a nameless Person or Service says nothing.
 */

const isText = (value) => typeof value === "string" && value.trim().length > 0;

const isPresent = (value) => {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.some(isPresent);
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
};

const asList = (value) => (Array.isArray(value) ? value : value === null || value === undefined ? [] : [value]);

const first = (value) => (Array.isArray(value) ? value[0] : value);

const missing = (node, keys) => keys.filter((key) => !isPresent(node[key])).map((key) => `no ${key}`);

const RULES = {
  FAQPage(node) {
    const questions = asList(node.mainEntity);
    if (questions.length === 0) return ["mainEntity has no questions"];
    const out = [];
    questions.forEach((question, index) => {
      const n = index + 1;
      if (!question || typeof question !== "object") {
        out.push(`question ${n} is not an object`);
        return;
      }
      if (!isText(question.name)) out.push(`question ${n} has no name`);
      const answer = first(question.acceptedAnswer);
      if (!answer || typeof answer !== "object" || !isText(answer.text)) {
        out.push(`question ${n} has no acceptedAnswer.text`);
      }
    });
    return out;
  },

  BreadcrumbList(node) {
    const items = asList(node.itemListElement);
    if (items.length === 0) return ["itemListElement is empty"];
    const out = [];
    items.forEach((entry, index) => {
      const n = index + 1;
      if (!entry || typeof entry !== "object") {
        out.push(`item ${n} is not an object`);
        return;
      }
      const position = Number(entry.position);
      if (entry.position === undefined || entry.position === null || entry.position === "" || !Number.isInteger(position)) {
        out.push(`item ${n} has no position`);
      }
      const target = entry.item;
      const targetName = target && typeof target === "object" ? target.name : undefined;
      if (!isText(entry.name) && !isText(targetName)) out.push(`item ${n} has no name`);
      // Google: `item` may be omitted on the last crumb only, which is the page itself.
      const last = index === items.length - 1;
      const hasUrl = isText(target) || (target && typeof target === "object" && (isText(target["@id"]) || isText(target.url)));
      if (!last && !hasUrl) out.push(`item ${n} has no item URL`);
    });
    return out;
  },

  LocalBusiness: (node) => missing(node, ["name", "address"]),

  Course: (node) => missing(node, ["name", "description"]),

  JobPosting(node) {
    const out = missing(node, ["title", "description", "datePosted", "hiringOrganization"]);
    const remote =
      asList(node.jobLocationType).some((type) => String(type).toUpperCase() === "TELECOMMUTE") &&
      isPresent(node.applicantLocationRequirements);
    if (!remote && !isPresent(node.jobLocation)) {
      out.push("no jobLocation (or jobLocationType TELECOMMUTE with applicantLocationRequirements)");
    }
    return out;
  },

  Product(node) {
    const out = missing(node, ["name"]);
    if (!isPresent(node.offers) && !isPresent(node.review) && !isPresent(node.aggregateRating)) {
      out.push("no offers, review or aggregateRating");
    }
    return out;
  },

  Person: (node) => missing(node, ["name"]),

  Service: (node) => missing(node, ["name"]),
};

/** The types this module has a rule for, for the board's "what was checked" line. */
export const CHECKED_TYPES = Object.freeze(Object.keys(RULES));

/**
 * Every missing required property in one parsed JSON-LD value.
 *
 * Walks the whole tree, `@graph` included, so a Course nested in an ItemList or
 * an Organization nested in a JobPosting is checked where it sits. A node that
 * carries only `@type` and `@id` is a reference to a node declared elsewhere,
 * not a declaration, and is skipped: flagging it would report every
 * `"provider": { "@id": "#organization" }` as a nameless Organization.
 *
 * Returns strings like `"FAQPage: question 3 has no acceptedAnswer.text"`.
 */
export function requiredPropertyIssues(value) {
  const issues = [];
  const walk = (node) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== "object") return;

    const keys = Object.keys(node).filter((key) => key !== "@type" && key !== "@id" && key !== "@context");
    const isReference = keys.length === 0 && isText(node["@id"]);
    if (!isReference) {
      for (const type of asList(node["@type"])) {
        const rule = typeof type === "string" ? RULES[type] : undefined;
        if (rule) for (const issue of rule(node)) issues.push(`${type}: ${issue}`);
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "@type" && key !== "@context" && child && typeof child === "object") walk(child);
    }
  };
  walk(value);
  return [...new Set(issues)];
}
