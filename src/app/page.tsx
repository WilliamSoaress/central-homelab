import { readAlertConfig, type AlertConfig } from "@/lib/alerts";
import { readServices } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import type { LastChecks, Service } from "@/lib/service";
import { AdminFooter } from "./admin-footer";
import { requireSession } from "./require-session";
import { ServiceForm } from "./service-form";
import { ServiceList } from "./service-list";
import { SessionWatch, WhileSignedIn } from "./session-watch";

export const dynamic = "force-dynamic";

const ALERTS_LABEL: Record<AlertConfig["state"], string> = {
  on: "ativados",
  off: "desativados",
  invalid: "desativados, porque a configuração é inválida",
};

const LOAD_FAILED = "Não foi possível carregar os serviços.";

function loadServices():
  | { services: Service[]; latest: LastChecks }
  | { failure: string } {
  try {
    return readServices(Date.now());
  } catch (error) {
    return { failure: describeFailure(error, LOAD_FAILED) };
  }
}

export default async function Home() {
  const denied = await requireSession(LOAD_FAILED);
  if (denied) {
    return (
      <main>
        <h1>Central Homelab</h1>
        <p className="failure" role="alert">
          {denied.failure}
        </p>
      </main>
    );
  }
  const result = loadServices();

  return (
    <main>
      <h1>Central Homelab</h1>

      <SessionWatch>
        <section aria-labelledby="form-title">
          <h2 id="form-title">Cadastrar serviço</h2>
          <ServiceForm />
        </section>

        <section aria-labelledby="list-title">
          <h2 id="list-title">Serviços</h2>
          <WhileSignedIn>
            <p>
              Avisos de queda e de volta:{" "}
              {ALERTS_LABEL[readAlertConfig().state]}.
            </p>
          </WhileSignedIn>
          {"failure" in result ? (
            <p className="failure" role="alert">
              {result.failure}
            </p>
          ) : (
            <ServiceList services={result.services} initial={result.latest} />
          )}
        </section>
      </SessionWatch>
      <AdminFooter />
    </main>
  );
}
