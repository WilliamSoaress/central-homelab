import Link from "next/link";

export default function ServiceNotFound() {
  return (
    <main>
      <h1>Serviço não encontrado</h1>
      <p>Não há nenhum serviço cadastrado neste endereço.</p>
      <p>
        <Link href="/">Voltar para a lista</Link>
      </p>
    </main>
  );
}
