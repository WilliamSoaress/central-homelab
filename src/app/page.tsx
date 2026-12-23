import { listServices } from "@/lib/db";
import { describeFailure } from "@/lib/failure";
import type { Service } from "@/lib/service";
import { ServiceForm } from "./service-form";

export const dynamic = "force-dynamic";

function loadServices(): { services: Service[] } | { failure: string } {
  try {
    return { services: listServices() };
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
        ) : (
          <ServiceList services={result.services} />
        )}
      </section>
    </main>
  );
}

function ServiceList({ services }: { services: Service[] }) {
  if (services.length === 0) {
    return <p>Ainda não há nenhum serviço cadastrado.</p>;
  }
  return (
    <ul className="services">
      {services.map((service) => (
        <li key={service.id}>
          <strong>{service.name}</strong>
          {/* Texto, e não link, para o navegador nunca consultar a URL. */}
          <span>{service.url}</span>
          <span>
            A cada {service.intervalMinutes}{" "}
            {service.intervalMinutes === 1 ? "minuto" : "minutos"}
          </span>
        </li>
      ))}
    </ul>
  );
}
