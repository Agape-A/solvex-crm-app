-- Solvex CRM — due richieste di Andrea, dic 2026.
--
-- 1) "Tutti i dirigenti devono avere la possibilità di essere legati ai
--    clienti come per i tecnici": nessuna modifica serve qui lato
--    database. "tech_responsible_id" (0041_responsabile_cliente.sql) è
--    sempre stata una semplice FK verso profiles(id), senza alcun vincolo
--    sul reparto/ruolo del profilo assegnato — solo CHI PUÒ assegnarlo è
--    ristretto (enforce_client_tech_responsible_permissions, invariato
--    qui). La modifica vera è solo lato frontend (Clients.tsx): l'elenco
--    dei profili selezionabili come "Responsabile cliente" ora include
--    anche i dirigenti, non solo il reparto tecnico.
--
-- 2) "Devi dare la possibilità di modificare i dati dei clienti, anche del
--    nome" per il tecnico responsabile: prima un tecnico poteva solo CREARE
--    un cliente (0061_tecnico_inserisce_clienti.sql) e poi la scheda
--    restava di sola lettura per sempre, anche per lui stesso. Ora, se è
--    LUI il responsabile cliente assegnato (tech_responsible_id =
--    auth.uid()), può anche modificarla — qualunque campo, nome incluso.
--    Nessun altro cliente diventa modificabile da un tecnico: solo quelli
--    di cui è davvero responsabile.
--
--    Serve estendere anche clients_select, non solo clients_update:
--    altrimenti un tecnico reso responsabile di un cliente che non ha
--    creato lui e su cui non ha trattative con validazione tecnica attiva
--    non lo vedrebbe comparire affatto nell'elenco (la visibilità era
--    rimasta deliberatamente quella di 0038, per scelta esplicita presa con
--    Andrea in 0041 — ora che può anche modificarlo, deve anche vederlo).
--
--    Resta INVARIATO: un tecnico non può comunque riassegnare
--    tech_responsible_id (il trigger enforce_client_tech_responsible_permissions
--    lo blocca a prescindere da questa policy) né eliminare un cliente
--    (clients_delete non toccata qui — resta solo commerciale/dirigente,
--    vedi canManage in Clients.tsx).

drop policy if exists "clients_select" on public.clients;
create policy "clients_select" on public.clients
  for select using (
    public.current_role() = 'dirigente'
    or (public.current_department() = 'commerciale' and (owner_id = auth.uid() or owner_id is null))
    or (public.current_department() = 'tecnico' and (
          owner_id = auth.uid()
          or tech_responsible_id = auth.uid()
          or exists (
            select 1 from public.deals d
            where d.client_id = clients.id and d.requires_tech_validation = true
          )
        ))
  );

drop policy if exists "clients_update" on public.clients;
create policy "clients_update" on public.clients
  for update
  using (
    public.current_role() = 'dirigente'
    or (public.current_department() = 'commerciale' and (owner_id = auth.uid() or owner_id is null))
    or (public.current_department() = 'tecnico' and tech_responsible_id = auth.uid())
  )
  with check (
    public.current_role() = 'dirigente'
    or (public.current_department() = 'commerciale' and (owner_id = auth.uid() or owner_id is null))
    or (public.current_department() = 'tecnico' and tech_responsible_id = auth.uid())
  );
