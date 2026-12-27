/** What a crawler reads a site for. */
export type Purpose = "search" | "assistant" | "training";

export interface Crawler {
  /** The name its owner documents for robots.txt. */
  name: string;
  /** Whose rules it follows when robots.txt does not name it. */
  follows?: string;
  purpose: Purpose;
  what: string;
}

// From each owner's documentation, December 2026. Fetchers that act for a person and may skip
// robots.txt (ChatGPT-User, Perplexity-User) are left out: a rule for them promises nothing.
export const CRAWLERS: readonly Crawler[] = [
  { name: "Googlebot", purpose: "search", what: "Google Search, with its AI answers" },
  { name: "bingbot", purpose: "search", what: "Bing and Copilot" },
  { name: "DuckDuckBot", purpose: "search", what: "DuckDuckGo" },
  { name: "Applebot", follows: "Googlebot", purpose: "search", what: "Siri, Spotlight and Safari" },
  { name: "YandexBot", follows: "Yandex", purpose: "search", what: "Yandex" },
  { name: "OAI-SearchBot", purpose: "assistant", what: "Search in ChatGPT" },
  { name: "Claude-SearchBot", purpose: "assistant", what: "Search in Claude" },
  { name: "Claude-User", purpose: "assistant", what: "Pages people ask Claude about" },
  { name: "PerplexityBot", purpose: "assistant", what: "Perplexity" },
  { name: "GPTBot", purpose: "training", what: "OpenAI's models" },
  { name: "ClaudeBot", purpose: "training", what: "Anthropic's models" },
  { name: "Google-Extended", purpose: "training", what: "Google's Gemini models; no effect on Search" },
  { name: "Applebot-Extended", purpose: "training", what: "Apple's models; no effect on Siri or Spotlight" },
  { name: "CCBot", purpose: "training", what: "Common Crawl, which many models learn from" },
];
