#!/bin/sh
# Lancé une seule fois par PostgreSQL, à la création de la base.
# Le compte de l'application lit et écrit des lignes. Il ne peut pas modifier la structure.
set -eu
psql -v ON_ERROR_STOP=1 -v password="$DB_APP_PASSWORD" --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
create role trade_capital_app login nosuperuser nocreatedb nocreaterole password :'password';
grant connect on database trade_capital to trade_capital_app;
revoke all on schema public from public;
grant usage on schema public to trade_capital_app;
alter default privileges in schema public grant select, insert, update, delete on tables to trade_capital_app;
alter default privileges in schema public grant usage, select on sequences to trade_capital_app;
alter default privileges in schema public grant execute on functions to trade_capital_app;
SQL
