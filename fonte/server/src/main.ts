import { join } from 'node:path';
import { lerConfig } from './config.ts';
import { abrirDb } from './db.ts';
import { Armazem } from './blocos.ts';
import { carregarChaves } from './crypto.ts';
import { Nuvem } from './nuvem.ts';
import { criarApp } from './app.ts';

const config = lerConfig();
const chaves = carregarChaves({ arquivo: config.arquivoChave });
const db = abrirDb(join(config.dados, 'pugoticloud.db'));
const nuvem = new Nuvem(db, new Armazem(join(config.dados, 'blocos')), chaves);
const app = await criarApp(nuvem, config);

// Manutenção leve a cada hora (nunca varre o disco; só o banco).
const manutencao = setInterval(() => {
  nuvem.manutencao().then(
    (r) => (r.blocos || r.lixeira || r.envios) && app.log.info({ manutencao: r }),
    (e) => app.log.error(e),
  );
}, 3600_000);
manutencao.unref();

const encerrar = async () => {
  clearInterval(manutencao);
  await app.close();
  db.close();
  process.exit(0);
};
process.on('SIGTERM', encerrar);
process.on('SIGINT', encerrar);

await app.listen({ port: config.porta, host: config.host });
console.log(`Pugoticloud em http://${config.host}:${config.porta}${config.loginDev ? ' (login de desenvolvimento ligado)' : ''}`);
