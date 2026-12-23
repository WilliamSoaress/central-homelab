// Carregado no processo do app por testes que comparam leituras diferentes:
// para o relógio do servidor em TEST_NOW. Os temporizadores seguem normais.
const now = Number(process.env.TEST_NOW);
Date.now = () => now;
