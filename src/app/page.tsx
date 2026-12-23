import { readAlertConfig, type AlertConfig } from "@/lib/alerts";
import { readServices } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import type { LastChecks, Service } from "@/lib/service";
import { ServiceForm } from "./service-form";
import { ServiceList } from "./service-list";

export const dynamic = "force-dynamic";

const ALERTS_LABEL: Record<AlertConfig["state"], string> = {
  on: "ativados",
  off: "desativados",
  invalid: "desativados, porque a configuração é inválida",
};

function loadServices():
  | { services: Service[]; latest: LastChecks }
  | { failure: string } {
  try {
    return readServices(Date.now());
  } catch (error) {
    return {
      failure: describeFailure(error, "Não foi possível carregar os serviços."),
    };
  }
}

export default function Home() {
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
        ) : result.services.length === 0 ? (
          <p>Ainda não há nenhum serviço cadastrado.</p>
        ) : (
          <ServiceList services={result.services} initial={result.latest} />
        )}
      </section>
    </main>
  );
}
