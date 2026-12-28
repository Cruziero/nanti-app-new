import { invoiceWorkflow, wibInstant, wibLocal } from "@/lib/nanti-delegation";
import { createFileRoute } from "@tanstack/react-router";
import { toast } from "sonner";
import { TriangleAlert as AlertTriangle, Hourglass } from "lucide-react";
import { EmptyState, PageHeader, Section } from "@/components/nanti/app-shell";
import { useNanti } from "@/lib/nanti-store";
import { formatDate, openItems, waitingDays } from "@/lib/nanti-utils";
import { useItemDetail } from "@/components/nanti/item-detail";

export const Route = createFileRoute("/app/waiting")({
  head: () => ({
    meta: [
      { title: "Waiting - NANTI" },
      { name: "description", content: "People and things you're waiting on." },
    ],
  }),
  component: WaitingPage,
});

function WaitingPage() {
  const { items, personOf, complete, editItem, markWaitingFollowedUp } = useNanti();
  const openDetail = useItemDetail();
  const list = openItems(items)
    .filter((i) => i.kind === "waiting")
    .sort((a, b) => waitingDays(b) - waitingDays(a));

  return (
    <div>
      <PageHeader title="Waiting" subtitle="Who are you waiting for?" />

      {list.length === 0 ? (
        <EmptyState title="No one is keeping you waiting." hint="Everyone has replied to you." />
      ) : (
        <Section title="Menunggu balasan" count={list.length}>
          {list.map((item) => {
            const person = personOf(item.personId);
            const days = waitingDays(item);
            const invoice = item.semanticContext?.workflow === invoiceWorkflow;
            const stale = days >= 4;
            const followUpDue = item.followUpAt
              ? new Date(item.followUpAt).getTime() <= Date.now()
              : days >= 2;
            return (
              <div key={item.id} className="flex items-start gap-3 px-1 py-3">
                <Hourglass className="mt-0.5 size-3.5 shrink-0 text-muted-foreground/60" />
                <div className="min-w-0 flex-1">
                  <button className="text-left" onClick={() => openDetail(item.id)}>
                    <p className="text-[14px] font-medium">
                      {person ? `${person.name} - ${person.org}` : item.source}
                    </p>
                  </button>
                  <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                    Waiting for: {item.title}
                  </p>
                  <p className="mt-0.5 text-[11.5px] text-muted-foreground/60">
                    Since {formatDate(item.since)} - {days} days
                    {item.followUpAt && !invoice
                      ? ` · next check ${formatDate(item.followUpAt.slice(0, 10))}`
                      : ""}
                    {item.followUpCount ? ` · followed up ${item.followUpCount}×` : ""}
                  </p>
                  {invoice && item.followUpAt && (
                    <form key={item.followUpAt} className="mt-2 flex flex-wrap items-end gap-2"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        const input = String(new FormData(event.currentTarget).get("check"));
                        const [day, time] = input.split("T");
                        const at = wibInstant(day || "", time || "");
                        if (!at || Date.parse(at) === Date.parse(item.followUpAt || "")) return;
                        if (await editItem(item.id, {
                          followUpAt: at, pendingInvoice: undefined,
                          ...(item.followUpCount ? {} : { semanticContext: { promisedAt: at, when: day + " " + time + " WIB" } }),
                        })) toast.success("Jadwal invoice diperbarui");
                      }}>
                      <label className="text-xs">{item.followUpCount ? "Cek berikutnya (WIB)" : "Janji dan waktu cek (WIB)"}
                        <input type="datetime-local" name="check" required
                          defaultValue={wibLocal(item.followUpAt)}
                          className="block max-w-full rounded border p-1" />
                      </label>
                      <button className="rounded border px-2 py-1 text-xs">Koreksi jadwal</button>
                    </form>
                  )}
                  {invoice && item.pendingInvoice && followUpDue &&
                    Date.parse(item.pendingInvoice.at) === Date.parse(item.followUpAt || "") && (
                    <label className="mt-3 block text-xs">
                      Draf tindak lanjut untuk {item.personName} · belum dikirim
                      <textarea key={item.pendingInvoice.version} defaultValue={item.pendingInvoice.text}
                        className="mt-1 block w-full rounded border p-2 text-sm" rows={3} />
                    </label>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {followUpDue ? (
                    <button
                      onClick={async () => {
                        if (!await markWaitingFollowedUp(item.id, 2)) return;
                        toast.success("Follow-up recorded · checking again in 2 days");
                      }}
                      className="rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11.5px] font-medium text-amber-700 transition-colors hover:bg-amber-100"
                    >
                      I followed up
                    </button>
                  ) : stale ? (
                    <span className="flex items-center gap-1 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                      <AlertTriangle className="size-3" /> Stale
                    </span>
                  ) : null}
                  <button
                    onClick={async () => {
                      if (!await complete(item.id)) return;
                      toast.success("Marked received");
                    }}
                    className="rounded-md border border-border px-2.5 py-1 text-[11.5px] font-medium text-muted-foreground transition-colors hover:bg-secondary"
                  >
                    Done
                  </button>
                </div>
              </div>
            );
          })}
        </Section>
      )}
    </div>
  );
}
