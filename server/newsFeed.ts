import crypto from 'node:crypto';
import type { NewsItem } from '../shared/types.js';
import { WATCHLIST } from './watchlist.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const RSS_FEEDS = [
  {
    name: 'Yahoo Finance',
    url: 'https://finance.yahoo.com/news/rssindex',
  },
  {
    name: 'CNBC Markets',
    url: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664',
  },
  {
    name: 'CoinDesk',
    url: 'https://www.coindesk.com/arc/outboundfeeds/rss/',
  },
  {
    name: 'Google News Markets',
    url: 'https://news.google.com/rss/search?q=(NVDA+OR+AAPL+OR+TSLA+OR+MSFT+OR+Bitcoin+OR+Solana+OR+Ethereum+OR+Fed)+when:1d&hl=en-US&gl=US&ceid=US:en',
  },
];

const BULLISH_CATALYSTS: Array<{ pattern: RegExp; weight: number; tag: string }> = [
  { pattern: /\b(beats?|topped|exceeds?|blowout)\b[^.]{0,30}\b(earnings|estimates|revenue|eps)\b/i, weight: 38, tag: 'Earnings Beat' },
  { pattern: /\b(raises?|lifts?|boosts?)\b[^.]{0,24}\b(guidance|outlook|forecast|price target)\b/i, weight: 34, tag: 'Guidance Raised' },
  { pattern: /\b(upgrade[ds]?|outperform|overweight|buy rating|price target raised)\b/i, weight: 28, tag: 'Analyst Upgrade' },
  { pattern: /\b(etf approv|spot etf|inflows?|record inflows?|institutional)\b/i, weight: 32, tag: 'Institutional Inflow' },
  { pattern: /\b(partnership|deal with|contract|acquires?|acquisition|breakthrough|launches?)\b/i, weight: 24, tag: 'Major Catalyst' },
  { pattern: /\b(rate cut|dovish|cooling inflation|soft landing|stimulus)\b/i, weight: 26, tag: 'Macro Tailwind' },
  { pattern: /\b(surge[ds]?|soar[ds]?|rally|rallies|jumps?|breakout|all-time high|record high)\b/i, weight: 20, tag: 'Momentum Surge' },
  { pattern: /\b(buyback|repurchase|dividend hike|stock split)\b/i, weight: 22, tag: 'Shareholder Return' },
  { pattern: /\b(ai boom|ai demand|data center|gpu demand)\b/i, weight: 18, tag: 'AI Demand' },
];

const BEARISH_CATALYSTS: Array<{ pattern: RegExp; weight: number; tag: string }> = [
  { pattern: /\b(miss(es|ed)?|falls short|disappoints?)\b[^.]{0,30}\b(earnings|estimates|revenue|eps)\b/i, weight: -38, tag: 'Earnings Miss' },
  { pattern: /\b(cuts?|lowers?|slashes?)\b[^.]{0,24}\b(guidance|outlook|forecast|price target)\b/i, weight: -35, tag: 'Guidance Cut' },
  { pattern: /\b(downgrade[ds]?|underperform|underweight|sell rating)\b/i, weight: -28, tag: 'Analyst Downgrade' },
  { pattern: /\b(sec lawsuit|sec probe|indict|fraud|hack(ed)?|exploit|bankrupt|insolven)\b/i, weight: -45, tag: 'Regulatory / Security Risk' },
  { pattern: /\b(tariff|sanction|export ban|export curb|antitrust|probe|investigation)\b/i, weight: -28, tag: 'Policy Headwind' },
  { pattern: /\b(plunge[ds]?|tumble[ds]?|crash(es|ed)?|slump[ds]?|sell-off|selloff|drops?)\b/i, weight: -22, tag: 'Selloff Pressure' },
  { pattern: /\b(hawkish|fed hike[ds]?|rate hike[ds]?|interest rate hike|hot inflation|recession|layoffs?|recall)\b/i, weight: -26, tag: 'Macro / Ops Risk' },
  { pattern: /\b(outflows?|liquidat(ion|ed))\b/i, weight: -22, tag: 'Capital Outflow' },
];

function stripXml(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTag(block: string, tag: string): string {
  const regex = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const match = block.match(regex);
  return match ? stripXml(match[1]) : '';
}

function matchSymbols(text: string): string[] {
  const lower = text.toLowerCase();
  const matched = new Set<string>();

  for (const item of WATCHLIST) {
    for (const kw of item.keywords) {
      if (kw.length <= 4) {
        const boundary = new RegExp(`\\b${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (boundary.test(text)) {
          matched.add(item.symbol);
          break;
        }
      } else if (lower.includes(kw.toLowerCase())) {
        matched.add(item.symbol);
        break;
      }
    }
  }

  // Broad crypto headlines map to BTC-USD & ETH-USD
  if (matched.size === 0 && /\b(crypto|cryptocurrency|digital assets|altcoin)\b/i.test(text)) {
    matched.add('BTC-USD');
    matched.add('ETH-USD');
  }

  return Array.from(matched);
}

function scoreHeadline(title: string, summary: string) {
  const combined = `${title} ${summary}`;
  let score = 0;
  const catalysts: string[] = [];

  for (const rule of BULLISH_CATALYSTS) {
    if (rule.pattern.test(combined)) {
      score += rule.weight;
      catalysts.push(rule.tag);
    }
  }

  for (const rule of BEARISH_CATALYSTS) {
    if (rule.pattern.test(combined)) {
      score += rule.weight;
      catalysts.push(rule.tag);
    }
  }

  const clamped = Math.max(-100, Math.min(100, score));
  const sentiment: NewsItem['sentiment'] =
    clamped >= 15 ? 'bullish' : clamped <= -15 ? 'bearish' : 'neutral';

  return {
    impactScore: clamped,
    sentiment,
    catalysts: Array.from(new Set(catalysts)).slice(0, 3),
  };
}

async function fetchRssFeed(feed: { name: string; url: string }): Promise<NewsItem[]> {
  try {
    const res = await fetch(feed.url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/xml, text/xml' },
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const itemBlocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];

    const items: NewsItem[] = [];
    for (const block of itemBlocks.slice(0, 18)) {
      const title = extractTag(block, 'title');
      if (!title || title.length < 12) continue;
      const link = extractTag(block, 'link');
      const pubDate = extractTag(block, 'pubDate');
      const description = extractTag(block, 'description').slice(0, 220);

      const symbols = matchSymbols(`${title} ${description}`);
      if (symbols.length === 0) continue;

      const parsedDate = pubDate ? new Date(pubDate) : new Date();
      const publishedAt = Number.isNaN(parsedDate.getTime())
        ? new Date().toISOString()
        : parsedDate.toISOString();

      const scored = scoreHeadline(title, description);
      const id = crypto.createHash('sha1').update(`${title}|${feed.name}`).digest('hex').slice(0, 12);

      items.push({
        id,
        title,
        source: feed.name,
        link,
        publishedAt,
        symbols,
        sentiment: scored.sentiment,
        impactScore: scored.impactScore,
        catalysts: scored.catalysts.length ? scored.catalysts : ['Market Mention'],
        summary: description || title,
      });
    }
    return items;
  } catch {
    return [];
  }
}

async function maybeEnrichWithLLM(items: NewsItem[]): Promise<NewsItem[]> {
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  if ((!geminiKey && !openaiKey) || items.length === 0) return items;

  const top = items.slice(0, 10);
  const prompt = `You are a quantitative financial news analyst. Score each headline for short-term tradable impact (-100 very bearish to +100 very bullish, 0 neutral). Return ONLY a JSON array of objects: [{"id":"...","impactScore":number,"sentiment":"bullish"|"bearish"|"neutral","catalysts":["short tag"]}].\n\nHeadlines:\n${JSON.stringify(
    top.map((i) => ({ id: i.id, title: i.title, symbols: i.symbols }))
  )}`;

  try {
    let rawText = '';
    if (geminiKey) {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.1 },
          }),
          signal: AbortSignal.timeout(10000),
        }
      );
      if (res.ok) {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';
      }
    } else if (openaiKey) {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.1,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        rawText = data.choices?.[0]?.message?.content ?? '';
      }
    }

    if (!rawText) return items;
    const jsonMatch = rawText.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return items;
    const parsed = JSON.parse(jsonMatch[0]) as Array<{
      id: string;
      impactScore: number;
      sentiment: 'bullish' | 'bearish' | 'neutral';
      catalysts?: string[];
    }>;

    const byId = new Map(parsed.map((p) => [p.id, p]));
    return items.map((item) => {
      const enriched = byId.get(item.id);
      if (!enriched) return item;
      return {
        ...item,
        impactScore: Math.max(-100, Math.min(100, Math.round(enriched.impactScore))),
        sentiment: enriched.sentiment,
        catalysts: enriched.catalysts?.length ? enriched.catalysts.slice(0, 3) : item.catalysts,
      };
    });
  } catch {
    return items;
  }
}

export async function fetchLiveNews(): Promise<NewsItem[]> {
  const batches = await Promise.all(RSS_FEEDS.map((f) => fetchRssFeed(f)));
  const deduped = new Map<string, NewsItem>();

  for (const list of batches) {
    for (const item of list) {
      const key = item.title.toLowerCase().slice(0, 64);
      if (!deduped.has(key)) {
        deduped.set(key, item);
      }
    }
  }

  const sorted = Array.from(deduped.values())
    .sort((a, b) => {
      const absDiff = Math.abs(b.impactScore) - Math.abs(a.impactScore);
      if (absDiff !== 0) return absDiff;
      return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
    })
    .slice(0, 40);

  return maybeEnrichWithLLM(sorted);
}
