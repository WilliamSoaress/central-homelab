import { listServices, listStatuses } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import type { Service, Statuses } from "@/lib/service";
import { ServiceForm } from "./service-form";
import { ServiceList } from "./service-list";

export const dynamic = "force-dynamic";

type Loaded = { services: Service[]; statuses: Statuses };

function loadServices(): Loaded | { failure: string } {
  try {
    return { services: listServices(), statuses: listStatuses(Date.now()) };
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
        {"failure" in result ? (
          <p className="failure" role="alert">
            {result.failure}
          </p>
        ) : result.services.length === 0 ? (
          <p>Ainda não há nenhum serviço cadastrado.</p>
        ) : (
          <ServiceList {...result} />
        )}
      </section>
    </main>
  );
}
