import { notFound } from "next/navigation";
import { getService } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import { parseId, type NewService } from "@/lib/service";
import { AdminFooter } from "../../../admin-footer";
import { requireSession } from "../../../require-session";
import { ServiceForm } from "../../../service-form";
import { SessionWatch } from "../../../session-watch";

export const dynamic = "force-dynamic";

const LOAD_FAILED = "Não foi possível carregar o serviço.";

function loadService(
  id: number,
): { service: NewService | null } | { failure: string } {
  try {
    return { service: getService(id) };
  } catch (error) {
    return { failure: describeFailure(error, LOAD_FAILED) };
  }
}

export default async function EditPage({
  params,
}: PageProps<"/servicos/[id]/editar">) {
  const denied = await requireSession(LOAD_FAILED);
  const id = parseId((await params).id);
  if (id === null) notFound();
  const result = denied ?? loadService(id);
  if ("service" in result && !result.service) notFound();

  return (
    <main>
      <p>
        <a href="/">Voltar para a lista</a>
      </p>
      <h1>Editar serviço</h1>
      {"failure" in result ? (
        <p className="failure" role="alert">
          {result.failure}
        </p>
      ) : (
        result.service && (
          <SessionWatch>
            <ServiceForm editing={{ id, ...result.service }} />
          </SessionWatch>
        )
      )}
      {!denied && <AdminFooter />}
    </main>
  );
}
