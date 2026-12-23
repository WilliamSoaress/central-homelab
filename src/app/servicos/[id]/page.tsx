import Link from "next/link";
import { notFound } from "next/navigation";
import { loadHistory } from "@/lib/load-history";
import { HistoryView } from "./history-view";

export const dynamic = "force-dynamic";

export default async function HistoryPage({
  params,
}: PageProps<"/servicos/[id]">) {
  const { id } = await params;
  const result = loadHistory(id);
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
        result.history && <HistoryView id={id} initial={result.history} />
      )}
    </main>
  );
}
