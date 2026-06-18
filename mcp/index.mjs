import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const GITHUB_TOKEN = process.env.GITHUB_TOKEN;
const GITHUB_OWNER = process.env.GITHUB_OWNER;
const GITHUB_REPO = process.env.GITHUB_REPO;

if (!GITHUB_TOKEN || !GITHUB_OWNER || !GITHUB_REPO) {
  console.error("Missing required environment variables: GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO");
  process.exit(1);
}

const API_BASE = "https://api.github.com";
const headers = {
  Authorization: `token ${GITHUB_TOKEN}`,
  "Content-Type": "application/json",
  "User-Agent": "wellulu-insight-mcp",
  Accept: "application/vnd.github.v3+json",
};

async function githubRequest(path, method = "GET", body = null) {
  const url = `${API_BASE}${path}`;
  const options = { method, headers };
  if (body) options.body = JSON.stringify(body);
  const res = await fetch(url, options);
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`GitHub API error ${res.status}: ${err}`);
  }
  return res.json();
}

// ツール定義
const tools = [
  {
    name: "create_insight",
    description: "会話から得られたインサイトを GitHub Issue として保存する",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "インサイトのタイトル" },
        summary: { type: "string", description: "インサイトの概要（1〜2文）" },
        detail: { type: "string", description: "インサイトの詳細内容" },
        category: {
          type: "string",
          enum: ["idea", "learning", "decision", "question", "action"],
          description: "カテゴリ",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "タグの配列",
        },
      },
      required: ["title", "summary", "category"],
    },
  },
  {
    name: "list_insights",
    description: "保存済みインサイトの一覧を取得する",
    inputSchema: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: ["idea", "learning", "decision", "question", "action"],
          description: "絞り込むカテゴリ（省略時は全件）",
        },
        state: {
          type: "string",
          enum: ["open", "closed", "all"],
          description: "Issue のステータス（デフォルト: open）",
        },
        limit: {
          type: "number",
          description: "取得件数（デフォルト: 20）",
        },
      },
    },
  },
  {
    name: "search_insights",
    description: "インサイトをキーワードで検索する",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "検索キーワード" },
        limit: { type: "number", description: "取得件数（デフォルト: 10）" },
      },
      required: ["query"],
    },
  },
];

// ツール実装
async function createInsight({ title, summary, detail, category, tags = [] }) {
  const labels = ["insight", category];
  if (tags.length > 0) {
    // タグをラベルとして追加（存在しない場合は作成）
    for (const tag of tags) {
      try {
        await githubRequest(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/labels`, "POST", {
          name: tag,
          color: "ededed",
        });
      } catch {
        // ラベルが既に存在する場合は無視
      }
      labels.push(tag);
    }
  }

  const body = [
    `## サマリー\n${summary}`,
    detail ? `## 詳細\n${detail}` : null,
    tags.length > 0 ? `## タグ\n${tags.map((t) => `\`${t}\``).join(", ")}` : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  const issue = await githubRequest(`/repos/${GITHUB_OWNER}/${GITHUB_REPO}/issues`, "POST", {
    title: `[Insight] ${title}`,
    body,
    labels,
  });

  return {
    id: issue.number,
    title: issue.title,
    url: issue.html_url,
    created_at: issue.created_at,
  };
}

async function listInsights({ category, state = "open", limit = 20 }) {
  const params = new URLSearchParams({
    labels: category ? `insight,${category}` : "insight",
    state,
    per_page: String(Math.min(limit, 100)),
  });

  const issues = await githubRequest(
    `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/issues?${params}`
  );

  return issues.map((issue) => ({
    id: issue.number,
    title: issue.title,
    url: issue.html_url,
    state: issue.state,
    labels: issue.labels.map((l) => l.name),
    created_at: issue.created_at,
  }));
}

async function searchInsights({ query, limit = 10 }) {
  const q = `${query} repo:${GITHUB_OWNER}/${GITHUB_REPO} label:insight is:issue`;
  const params = new URLSearchParams({ q, per_page: String(Math.min(limit, 30)) });

  const result = await githubRequest(`/search/issues?${params}`);

  return result.items.map((issue) => ({
    id: issue.number,
    title: issue.title,
    url: issue.html_url,
    state: issue.state,
    labels: issue.labels.map((l) => l.name),
    created_at: issue.created_at,
  }));
}

// MCP サーバー起動
const server = new Server(
  { name: "wellulu-insight", version: "1.0.0" },
  { capabilities: { tools: {} } }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    let result;
    if (name === "create_insight") result = await createInsight(args);
    else if (name === "list_insights") result = await listInsights(args);
    else if (name === "search_insights") result = await searchInsights(args);
    else throw new Error(`Unknown tool: ${name}`);

    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  } catch (err) {
    return {
      content: [{ type: "text", text: `Error: ${err.message}` }],
      isError: true,
    };
  }
});

const transport = new StdioServerTransport();
await server.connect(transport);
