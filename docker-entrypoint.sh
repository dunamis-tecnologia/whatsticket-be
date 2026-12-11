#!/bin/sh
set -e

# O codigo legado tem ~448 erros de tipo (tsconfig strict + models sequelize-typescript).
# O tsc emite o JS mesmo assim, e o runtime usa ts-node-dev --transpile-only,
# entao os tipos nunca sao checados em execucao. O dist/ so existe para o sequelize-cli,
# que le config/migrations de la (ver .sequelizerc).
echo ">> compilando typescript (erros de tipo sao tolerados)..."
npm run build || echo ">> tsc reportou erros de tipo; JS emitido mesmo assim, seguindo."

if [ ! -f dist/config/database.js ]; then
  echo "!! dist/config/database.js nao foi gerado, abortando." >&2
  exit 1
fi

echo ">> rodando migrations..."
npx sequelize db:migrate

echo ">> rodando seeds (ignora se ja existirem)..."
npx sequelize db:seed:all || echo ">> seeds ja aplicados, seguindo."

echo ">> subindo o servidor..."
exec "$@"
