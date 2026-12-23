import Link from "next/link";
import { notFound } from "next/navigation";
import { HISTORY_FAILED, loadHistory } from "@/lib/load-history";
import { AdminFooter } from "../../admin-footer";
import { requireSession } from "../../require-session";
import { SessionWatch } from "../../session-watch";
import { HistoryView } from "./history-view";

export const dynamic = "force-dynamic";

export default async function HistoryPage({
  params,
}: PageProps<"/servicos/[id]">) {
  const { id } = await params;
  const denied = await requireSession(HISTORY_FAILED);
  const result = denied ?? loadHistory(id);
  if ("history" in result && !result.history) notFound();

  return (
    <main>
      <p>
        <Link href="/">Voltar para a lista</Link>
      </p>
      {"failure" in result ? (
        <>
          <h1>Histórico</h1>
          <p className="failure" role="alert">
            {result.failure}
          </p>
        </>
      ) : (
        result.history && (
          <SessionWatch>
            <HistoryView id={id} initial={result.history} />
          </SessionWatch>
        )
      )}
      {!denied && <AdminFooter />}
    </main>
  );
}
