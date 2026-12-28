import type { Item } from "./nanti-types";
import { pendingInvoice } from "./nanti-delegation";

export function waitingToItem(item: Record<string, unknown>): Item {
  return {
    id: item["id"] as string,
    title: item["title"] as string,
    kind: "waiting",
    status: item["status"] === "received" ? "received" : "open",
    priority: "medium",
    since: (item["started_at"] as string)?.slice(0, 10),
    personId: (item["person_id"] as string) || undefined,
    projectId: (item["project_id"] as string) || undefined,
    personName: (item["person_name"] as string) || undefined,
    projectName: (item["project_name"] as string) || undefined,
    source: (item["source"] as string) || "",
    sourceType: (item["source_type"] as Item["sourceType"]) || undefined,
    quote: (item["quote"] as string) || "",
    aiNote: (item["ai_note"] as string) || "",
    confidence: typeof item["confidence"] === "number" ? item["confidence"] : 0.8,
    memoryStrength: 1.0,
    createdBy: "ai",
    createdAt: item["created_at"] as string,
    pendingInvoice: pendingInvoice(item),
    followUpAt: (item["follow_up_at"] as string) || undefined,
    lastFollowedUpAt: (item["last_followed_up_at"] as string) || undefined,
    followUpCount: (item["follow_up_count"] as number) || 0,
    autoFollowUpEnabled: item["auto_follow_up_enabled"] !== false,
    ...(item["semantic_context"] && typeof item["semantic_context"] === "object"
      ? { semanticContext: item["semantic_context"] as NonNullable<Item["semanticContext"]> }
      : {}),
  };
}
