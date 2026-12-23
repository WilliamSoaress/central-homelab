import { readAlertConfig, type AlertConfig } from "@/lib/alerts";
import { listServices, listStatuses } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import type { Service, Statuses } from "@/lib/service";
import { AdminFooter } from "./admin-footer";
import { requireSession } from "./require-session";
import { ServiceForm } from "./service-form";
import { ServiceList } from "./service-list";

export const dynamic = "force-dynamic";

const ALERTS_LABEL: Record<AlertConfig["state"], string> = {
  on: "ativados",
  off: "desativados",
  invalid: "desativados, porque a configuração é inválida",
};

const LOAD_FAILED = "Não foi possível carregar os serviços.";

type Loaded = { services: Service[]; statuses: Statuses };

function loadServices(): Loaded | { failure: string } {
  try {
    return { services: listServices(), statuses: listStatuses(Date.now()) };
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

      <section aria-labelledby="form-title">
        <h2 id="form-title">Cadastrar serviço</h2>
        <ServiceForm />
      </section>

      <section aria-labelledby="list-title">
        <h2 id="list-title">Serviços</h2>
        <p>Avisos de queda e de volta: {ALERTS_LABEL[readAlertConfig().state]}.</p>
        {"failure" in result ? (
          <p className="failure" role="alert">
            {result.failure}
          </p>
        ) : (
          <ServiceList {...result} />
        )}
      </section>
      <AdminFooter />
    </main>
  );
}
