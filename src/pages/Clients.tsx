import { useEffect, useState, type ChangeEvent, type FormEvent, type ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import * as XLSX from 'xlsx'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../context/AuthContext'
import { CommentThread } from '../components/CommentThread'
import { IconChevronsLeft } from '../components/Icons'
import { ActivityDetailsView } from './Pipeline'
import {
  APPOINTMENT_TYPE_LABELS,
  CLIENT_TYPE_LABELS,
  DEAL_STAGES,
  type ActivityLogEntry,
  type Appointment,
  type Client,
  type ClientType,
  type CommentRefTable,
  type Deal,
  type MarketingContact,
  type Profile,
  type Request,
} from '../lib/types'

const TYPE_FILTERS: (ClientType | 'tutti')[] = ['tutti', 'conceria', 'distributore', 'azienda_chimica']
// Semplificazione ruoli, ott 2026: dipendeva dal ruolo 'commerciale',
// ora dal reparto 'commerciale' (più il bypass dirigente, qui sotto).
const CAN_WRITE_DEPARTMENTS: string[] = ['commerciale']
// Anche il reparto tecnico può ora inserire nuovi clienti (richiesta di
// Andrea, nov 2026), ma solo QUELLO: resta "di sola lettura" su tutti gli
// altri (vedi canWrite/CAN_WRITE_DEPARTMENTS sopra, invariato) — un tecnico
// non può modificare o eliminare una scheda cliente già esistente, solo
// crearne una propria (coerente con 0059_tecnico_crea_contatti.sql, la
// stessa estensione già fatta per le trattative in Pipeline.tsx).
const CAN_CREATE_CLIENT_DEPARTMENTS: string[] = ['commerciale', 'tecnico']
const currency = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 })

export function Clients() {
  const { profile } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const [clients, setClients] = useState<Client[]>([])
  const [profiles, setProfiles] = useState<Profile[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [showImport, setShowImport] = useState(false)
  const [filter, setFilter] = useState<ClientType | 'tutti'>('tutti')
  const [techResponsibleFilter, setTechResponsibleFilter] = useState('')
  const [selected, setSelected] = useState<Client | null>(null)
  const [selectedDeals, setSelectedDeals] = useState<Deal[]>([])
  const [selectedRequests, setSelectedRequests] = useState<Request[]>([])
  const [selectedAppointments, setSelectedAppointments] = useState<Appointment[]>([])
  const [selectedContact, setSelectedContact] = useState<MarketingContact | null>(null)
  const [dealsLoading, setDealsLoading] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const canWrite = profile
    ? profile.role === 'dirigente' || (!!profile.department && CAN_WRITE_DEPARTMENTS.includes(profile.department))
    : false
  const canCreateClient = profile
    ? profile.role === 'dirigente' || (!!profile.department && CAN_CREATE_CLIENT_DEPARTMENTS.includes(profile.department))
    : false
  const canSeeDeals =
    profile?.role === 'dirigente' || (!!profile?.department && ['tecnico', 'commerciale'].includes(profile.department))
  // "Utente" (ex "Proprietario") è sempre il creatore della scheda e non è
  // più modificabile da nessuno, nemmeno da dirigente/amministrazione
  // (richiesta di Andrea, ott 2026, revisione "Nuovo Contatto") — nessun
  // picker owner qui; "ownerOptions" resta solo per risolvere l'id in nome
  // nella vista di sola lettura. La RLS impone comunque
  // "owner_id = auth.uid()" in insert (vedi 0040_nuovo_contatto.sql).
  const ownerOptions = profiles
    .filter((p) => p.department === 'commerciale' || p.role === 'dirigente')
    .sort((a, b) => a.full_name.localeCompare(b.full_name))
  // "Responsabile cliente" (0041_responsabile_cliente.sql, richiesta di
  // Andrea, ott 2026): il tecnico assegnato a un cliente — campo separato
  // da "Utente" qui sopra, pensato per dare a ogni tecnico un suo
  // portafoglio di clienti. Assegnabile/modificabile solo da dirigente/
  // amministrazione (imposto anche lato RLS con un trigger); chiunque può
  // però filtrare la lista clienti per questo campo, qui sotto. Da dic
  // 2026 (richiesta di Andrea: "tutti i dirigenti devono avere la
  // possibilità di essere legati ai clienti come per i tecnici") anche un
  // dirigente può comparire tra le opzioni assegnabili, non solo il
  // reparto tecnico — nessun vincolo da cambiare lato database: la colonna
  // è sempre stata una FK verso profiles(id) senza restrizioni di reparto,
  // solo CHI PUÒ assegnarla resta ristretto (trigger, invariato).
  const canAssignTechResponsible = profile?.role === 'dirigente'
  const techOptions = profiles
    .filter((p) => p.department === 'tecnico' || p.role === 'dirigente')
    .sort((a, b) => a.full_name.localeCompare(b.full_name))

  async function loadClients() {
    setLoading(true)
    const { data, error } = await supabase.from('clients').select('*').order('name')
    if (error) console.error(error)
    const rows = (data as Client[]) ?? []
    setClients(rows)
    // Se il cliente selezionato è ancora nell'elenco, aggiorna i suoi dati
    // (utile dopo una modifica); altrimenti chiudi il pannello di dettaglio.
    setSelected((current) => (current ? rows.find((r) => r.id === current.id) ?? null : null))
    setLoading(false)
  }

  async function loadLinkedRecords(client: Client) {
    if (!canSeeDeals) return
    setDealsLoading(true)
    // Le trattative hanno un vero collegamento (client_id) da sempre; da
    // 0010_integrazione.sql anche richieste e appuntamenti — i record creati
    // prima sono stati recuperati via backfill sul nome, quelli più vecchi o
    // con nome diverso restano intercettati dal confronto testuale qui sotto.
    const [dealsById, dealsByName, reqById, reqByName, apptById, apptByName, contactRes] = await Promise.all([
      supabase.from('deals').select('*').eq('client_id', client.id),
      supabase.from('deals').select('*').eq('client_name', client.name),
      supabase.from('requests').select('*').eq('client_id', client.id),
      supabase.from('requests').select('*').eq('sender', client.name),
      supabase.from('appointments').select('*').eq('client_id', client.id),
      supabase.from('appointments').select('*').eq('client_name', client.name),
      supabase.from('marketing_contacts').select('*').eq('client_id', client.id).limit(1).maybeSingle(),
    ])
    const mergedDeals = new Map<string, Deal>()
    for (const row of [...((dealsById.data as Deal[]) ?? []), ...((dealsByName.data as Deal[]) ?? [])]) {
      mergedDeals.set(row.id, row)
    }
    const mergedRequests = new Map<string, Request>()
    for (const row of [...((reqById.data as Request[]) ?? []), ...((reqByName.data as Request[]) ?? [])]) {
      mergedRequests.set(row.id, row)
    }
    const mergedAppointments = new Map<string, Appointment>()
    for (const row of [...((apptById.data as Appointment[]) ?? []), ...((apptByName.data as Appointment[]) ?? [])]) {
      mergedAppointments.set(row.id, row)
    }
    setSelectedDeals(Array.from(mergedDeals.values()))
    setSelectedRequests(Array.from(mergedRequests.values()))
    setSelectedAppointments(Array.from(mergedAppointments.values()))
    setSelectedContact((contactRes.data as MarketingContact | null) ?? null)
    setDealsLoading(false)
  }

  useEffect(() => {
    loadClients()
    supabase
      .from('profiles')
      .select('*')
      .then(({ data }) => setProfiles((data as Profile[]) ?? []))
  }, [])

  // Un link "da fuori" (ricerca globale nella sidebar, o un rimando da
  // un'altra scheda come Richieste) può indicare quale cliente aprire: si
  // applica ogni volta che l'URL lo porta, anche restando su questa pagina,
  // non solo al primo caricamento.
  useEffect(() => {
    const fromLink = searchParams.get('cliente')
    if (!fromLink || clients.length === 0) return
    const client = clients.find((c) => c.id === fromLink)
    if (client) setSelected(client)
    setSearchParams({}, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, clients])

  useEffect(() => {
    if (selected) {
      loadLinkedRecords(selected)
    } else {
      setSelectedDeals([])
      setSelectedRequests([])
      setSelectedAppointments([])
      setSelectedContact(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id])

  async function updateClient(client: Client, patch: Partial<Client>) {
    const { error } = await supabase.from('clients').update(patch).eq('id', client.id)
    if (error) {
      alert('Non è stato possibile salvare la modifica: ' + error.message)
      return
    }
    setSelected((s) => (s && s.id === client.id ? { ...s, ...patch } : s))
    setClients((cs) => cs.map((c) => (c.id === client.id ? { ...c, ...patch } : c)))
  }

  async function deleteClient(client: Client) {
    if (!window.confirm(`Eliminare definitivamente "${client.name}" dall'anagrafica? L'operazione non è reversibile.`)) {
      return
    }
    setDeleting(true)
    const { error } = await supabase.from('clients').delete().eq('id', client.id)
    setDeleting(false)
    if (error) {
      alert('Non è stato possibile eliminare il cliente: ' + error.message)
      return
    }
    setSelected(null)
    loadClients()
  }

  if (!profile) return null

  // Semplificazione ruoli, ott 2026: vedi la stessa nota in Pipeline.tsx.
  if (profile.role !== 'dirigente' && profile.department !== 'tecnico' && profile.department !== 'commerciale') {
    return (
      <div className="view">
        <h1>Clienti</h1>
        <p className="muted">Il tuo reparto non ha accesso all'anagrafica clienti.</p>
      </div>
    )
  }

  const filtered = clients.filter((c) => {
    if (filter !== 'tutti' && c.client_type !== filter) return false
    if (techResponsibleFilter && c.tech_responsible_id !== techResponsibleFilter) return false
    return true
  })

  const counts: Record<ClientType | 'tutti', number> = {
    tutti: clients.length,
    conceria: clients.filter((c) => c.client_type === 'conceria').length,
    distributore: clients.filter((c) => c.client_type === 'distributore').length,
    azienda_chimica: clients.filter((c) => c.client_type === 'azienda_chimica').length,
  }

  return (
    <div className="view">
      <div className="view-head">
        <h1>Clienti</h1>
        {canCreateClient && (
          <div className="view-head-actions">
            {canWrite && (
              <button
                className="btn btn-ghost"
                onClick={() => {
                  setShowImport((v) => !v)
                  setShowForm(false)
                }}
              >
                {showImport ? 'Annulla importazione' : 'Importa da Excel/CSV'}
              </button>
            )}
            <button
              className="btn btn-primary"
              onClick={() => {
                setShowForm((v) => !v)
                setShowImport(false)
              }}
            >
              {showForm ? 'Annulla' : '+ Nuovo cliente'}
            </button>
          </div>
        )}
      </div>

      <p className="muted">
        Concerie (vendita diretta), distributori/agenti (Italia ed estero) e aziende chimiche
        (private label) — tutti in un'unica anagrafica.
      </p>

      {showForm && profile && (
        <NewClientForm
          profile={profile}
          techOptions={techOptions}
          canAssignTechResponsible={canAssignTechResponsible}
          onCreated={() => { setShowForm(false); loadClients() }}
        />
      )}
      {showImport && profile && (
        <ImportClientsPanel
          profile={profile}
          techOptions={techOptions}
          canAssignTechResponsible={canAssignTechResponsible}
          onImported={() => { setShowImport(false); loadClients() }}
        />
      )}

      <div className="stage-btn-row client-filter-row">
        {TYPE_FILTERS.map((t) => (
          <button
            key={t}
            className={'stage-btn' + (filter === t ? ' current' : '')}
            onClick={() => setFilter(t)}
          >
            {t === 'tutti' ? 'Tutti' : CLIENT_TYPE_LABELS[t]} <span className="muted">· {counts[t]}</span>
          </button>
        ))}
        <select
          className="client-tech-responsible-filter"
          value={techResponsibleFilter}
          onChange={(e) => setTechResponsibleFilter(e.target.value)}
        >
          <option value="">Tutti i responsabili cliente</option>
          {techOptions.map((p) => (
            <option key={p.id} value={p.id}>
              {p.full_name}
            </option>
          ))}
        </select>
      </div>

      {loading && <p className="muted">Caricamento…</p>}
      {!loading && filtered.length === 0 && <p className="muted">Nessun cliente in questa categoria.</p>}

      <div className={'req-layout' + (selected ? ' req-layout-detail-open' : '')}>
        <div className="card client-list">
          {filtered.map((c) => (
            <div
              className={'client-row client-row-clickable' + (selected?.id === c.id ? ' selected' : '')}
              key={c.id}
              onClick={() => setSelected(c)}
            >
              <div className="client-row-main">
                <strong>{c.name}</strong>
                <span className="muted">{c.sector || '—'}</span>
                {(c.contact_name || c.contact_email || c.contact_phone) && (
                  <span className="muted client-contact">
                    {[c.contact_name, c.contact_email, c.contact_phone].filter(Boolean).join(' · ')}
                  </span>
                )}
              </div>
              <span className={'pill client-type-' + c.client_type}>{CLIENT_TYPE_LABELS[c.client_type]}</span>
              <span className="muted client-country">{c.country}</span>
            </div>
          ))}
        </div>

        <div className="card detail-panel">
          {!selected && <p className="muted">Seleziona un cliente dall'elenco per vedere il dettaglio.</p>}
          {selected && (
            <ClientDetail
              client={selected}
              canWrite={
                canWrite ||
                // Richiesta di Andrea, dic 2026: "devi dare la possibilità
                // di modificare i dati dei clienti, anche del nome" — il
                // tecnico assegnato come responsabile cliente di QUESTA
                // scheda (non più solo chi l'ha creata) può ora modificarla,
                // non solo vederla di sola lettura come prima (vedi anche
                // 0067_dirigente_responsabile_e_tecnico_modifica.sql, che fa
                // valere la stessa regola lato RLS).
                (profile.department === 'tecnico' && selected.tech_responsible_id === profile.id)
              }
              canManage={canWrite}
              canSeeDeals={canSeeDeals}
              owners={ownerOptions}
              techOptions={techOptions}
              canAssignTechResponsible={canAssignTechResponsible}
              assignees={profiles}
              deals={selectedDeals}
              requests={selectedRequests}
              appointments={selectedAppointments}
              contact={selectedContact}
              dealsLoading={dealsLoading}
              deleting={deleting}
              onChange={(patch) => updateClient(selected, patch)}
              onDelete={() => deleteClient(selected)}
              onBack={() => setSelected(null)}
            />
          )}
        </div>
      </div>
    </div>
  )
}

type TimelineKind = 'trattativa' | 'richiesta' | 'appuntamento'

// Ogni voce porta con sé anche il record originale (deal/request/
// appointment): serve a mostrare TUTTI i dettagli dell'attività quando la
// riga viene espansa (richiesta di Andrea, ott 2026: "ogni scheda cliente
// deve riportare tutte le attività del cliente, consultabili") — prima la
// cronologia mostrava solo un riassunto su una riga, senza modo di vedere
// il resto (incontro, temi trattati, referente contatto, allegati, testo
// della richiesta, note dell'appuntamento...).
type TimelineItem =
  | { id: string; date: Date; kind: 'trattativa'; title: string; sub: string; badge: string; badgeClass: string; deal: Deal }
  | { id: string; date: Date; kind: 'richiesta'; title: string; sub: string; badge: string; badgeClass: string; request: Request }
  | {
      id: string
      date: Date
      kind: 'appuntamento'
      title: string
      sub: string
      badge: string
      badgeClass: string
      appointment: Appointment
    }

const TIMELINE_LABEL: Record<TimelineKind, string> = {
  trattativa: 'Trattativa',
  richiesta: 'Richiesta',
  appuntamento: 'Appuntamento',
}

function buildTimeline(deals: Deal[], requests: Request[], appointments: Appointment[]): TimelineItem[] {
  const items: TimelineItem[] = [
    ...deals.map((d): TimelineItem => ({
      id: 'deal-' + d.id,
      date: new Date(d.created_at),
      kind: 'trattativa',
      title: d.product,
      sub: currency.format(d.value_estimate),
      badge: DEAL_STAGES.find((s) => s.id === d.stage)?.label ?? d.stage,
      badgeClass: 'client-deal-stage',
      deal: d,
    })),
    ...requests.map((r): TimelineItem => ({
      id: 'req-' + r.id,
      date: new Date(r.created_at),
      kind: 'richiesta',
      title: r.subject,
      sub: r.department,
      badge: r.status,
      badgeClass: 'pill-' + r.status,
      request: r,
    })),
    ...appointments.map((a): TimelineItem => ({
      id: 'appt-' + a.id,
      date: new Date(a.appointment_at),
      kind: 'appuntamento',
      title: a.subject,
      sub: new Date(a.appointment_at).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' }),
      badge: APPOINTMENT_TYPE_LABELS[a.type],
      badgeClass: 'client-deal-stage',
      appointment: a,
    })),
  ]
  return items.sort((a, b) => b.date.getTime() - a.date.getTime())
}

// Cronologia degli eventi registrati automaticamente sul record (creazione,
// cambio fase/stato...) — tabella generica "activity_log", già usata per il
// feed della Dashboard ma non ancora per-record da nessuna parte. Qui
// diventa gli "sviluppi" di una singola attività, richiesti da Andrea (ott
// 2026): "cliccando sull'attività si deve vedere tutte le informazioni
// collegate, sviluppi commenti note chat tutto".
function TimelineActivityLog({
  refTable,
  refId,
  assignees,
}: {
  refTable: CommentRefTable
  refId: string
  assignees: Profile[]
}) {
  const [entries, setEntries] = useState<ActivityLogEntry[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    supabase
      .from('activity_log')
      .select('*')
      .eq('ref_table', refTable)
      .eq('ref_id', refId)
      .order('created_at')
      .then(({ data }) => {
        if (cancelled) return
        setEntries((data as ActivityLogEntry[]) ?? [])
        setLoading(false)
      })
    return () => { cancelled = true }
  }, [refTable, refId])

  return (
    <div className="client-timeline-log">
      <div className="section-title client-deals-title">Sviluppi</div>
      {loading && <p className="muted">Caricamento…</p>}
      {!loading && entries.length === 0 && <p className="muted">Nessuno sviluppo registrato.</p>}
      {!loading && entries.length > 0 && (
        <ul className="client-timeline-log-list">
          {entries.map((e) => (
            <li key={e.id}>
              <span className="muted">
                {new Date(e.created_at).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' })}
              </span>{' '}
              — {e.message}
              {e.actor_id && (
                <span className="muted"> · {assignees.find((p) => p.id === e.actor_id)?.full_name ?? 'Utente'}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// Dettaglio completo di una voce della cronologia, mostrato quando la riga
// viene espansa (richiesta di Andrea, ott 2026: "cliccando sull'attività si
// deve vedere tutte le informazioni collegate, sviluppi commenti note chat
// tutto"). Per le trattative riusa ActivityDetailsView di Pipeline.tsx
// (stessa resa dei campi guidati vista lì), per richieste e appuntamenti
// mostra i campi propri di quei moduli — e per tutte, in fondo, gli
// "sviluppi" (TimelineActivityLog qui sopra) e lo stesso CommentThread
// (commenti + "manda come richiesta a…", la chat del record) già usato
// nelle pagine Pipeline/Richieste/Calendario per questo stesso record.
function TimelineItemDetail({ item, assignees }: { item: TimelineItem; assignees: Profile[] }) {
  const refTable: CommentRefTable =
    item.kind === 'trattativa' ? 'deals' : item.kind === 'richiesta' ? 'requests' : 'appointments'
  const refId = item.kind === 'trattativa' ? item.deal.id : item.kind === 'richiesta' ? item.request.id : item.appointment.id

  let fields: ReactNode
  if (item.kind === 'trattativa') {
    fields = (
      <>
        <ActivityDetailsView details={item.deal.activity_details} />
        {item.deal.note && (
          <p className="muted"><strong>Nota:</strong> {item.deal.note}</p>
        )}
      </>
    )
  } else if (item.kind === 'richiesta') {
    const r = item.request
    fields = (
      <div className="activity-details-grid">
        <span><strong>Mittente:</strong> {r.sender}</span>
        <span><strong>Tipo:</strong> {r.type}</span>
        <span><strong>Reparto:</strong> {r.department}</span>
        <span><strong>Priorità:</strong> {r.priority}</span>
        {r.due_date && <span><strong>Scadenza:</strong> {new Date(r.due_date).toLocaleDateString('it-IT')}</span>}
        {r.body && <span><strong>Testo:</strong> {r.body}</span>}
      </div>
    )
  } else {
    const a = item.appointment
    const assignee = a.assignee_id ? assignees.find((p) => p.id === a.assignee_id) : undefined
    fields = (
      <div className="activity-details-grid">
        <span><strong>Quando:</strong> {new Date(a.appointment_at).toLocaleString('it-IT', { dateStyle: 'full', timeStyle: 'short' })}</span>
        <span><strong>Tipo:</strong> {APPOINTMENT_TYPE_LABELS[a.type]}</span>
        {assignee && <span><strong>Assegnato a:</strong> {assignee.full_name}</span>}
        {a.note && <span><strong>Nota:</strong> {a.note}</span>}
      </div>
    )
  }

  return (
    <div className="client-timeline-detail">
      {fields}
      <TimelineActivityLog refTable={refTable} refId={refId} assignees={assignees} />
      <CommentThread refTable={refTable} refId={refId} refLabel={item.title} />
    </div>
  )
}

function ClientDetail({
  client,
  canWrite,
  canManage,
  canSeeDeals,
  owners,
  techOptions,
  canAssignTechResponsible,
  assignees,
  deals,
  requests,
  appointments,
  contact,
  dealsLoading,
  deleting,
  onChange,
  onDelete,
  onBack,
}: {
  client: Client
  // "Può modificare i campi di QUESTA scheda" — commerciale/dirigente
  // sempre, più un tecnico quando è lui il responsabile cliente assegnato
  // (vedi il calcolo in Clients(), sopra).
  canWrite: boolean
  // "Può eliminare/gestire la scheda" — resta SOLO commerciale/dirigente,
  // invariato: estendere la modifica dei campi al tecnico responsabile
  // (sopra) non tocca chi può cancellare un cliente.
  canManage: boolean
  canSeeDeals: boolean
  owners: Profile[]
  techOptions: Profile[]
  canAssignTechResponsible: boolean
  assignees: Profile[]
  deals: Deal[]
  requests: Request[]
  appointments: Appointment[]
  contact: MarketingContact | null
  dealsLoading: boolean
  deleting: boolean
  onChange: (patch: Partial<Client>) => void
  onDelete: () => void
  // Su telefono lista e dettaglio non stanno più una sopra l'altra: il
  // dettaglio sostituisce la lista a tutto schermo, quindi serve un modo per
  // tornare indietro (richiesta di Andrea ott 2026). Il bottone esiste
  // sempre, resta nascosto da CSS sopra gli 860px dove non serve.
  onBack: () => void
}) {
  // "Modifica scheda" (richiesta di Andrea, dic 2026: "la modifica deve
  // poter essere attivabile e salvabile, non libera così") — i campi sono
  // di sola lettura finché non si entra esplicitamente in modifica; nulla
  // viene scritto finché non si preme "Salva modifiche" (prima invece ogni
  // campo si salvava da solo al volo, appena si usciva dal campo).
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(client.name)
  const [sector, setSector] = useState(client.sector ?? '')
  const [country, setCountry] = useState(client.country)
  const [clientType, setClientType] = useState<ClientType>(client.client_type)
  const [contactName, setContactName] = useState(client.contact_name ?? '')
  const [contactRole, setContactRole] = useState(client.contact_role ?? '')
  const [contactEmail, setContactEmail] = useState(client.contact_email ?? '')
  const [contactPhone, setContactPhone] = useState(client.contact_phone ?? '')
  const [techResponsibleId, setTechResponsibleId] = useState(client.tech_responsible_id ?? '')
  // Riga della cronologia aperta (al più una per volta) — richiesta di
  // Andrea, ott 2026: "tutte le attività del cliente, consultabili".
  const [expandedTimelineId, setExpandedTimelineId] = useState<string | null>(null)

  function resetFields() {
    setName(client.name)
    setSector(client.sector ?? '')
    setCountry(client.country)
    setClientType(client.client_type)
    setContactName(client.contact_name ?? '')
    setContactRole(client.contact_role ?? '')
    setContactEmail(client.contact_email ?? '')
    setContactPhone(client.contact_phone ?? '')
    setTechResponsibleId(client.tech_responsible_id ?? '')
  }

  useEffect(() => {
    resetFields()
    setEditing(false)
    setExpandedTimelineId(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.id])

  function handleSave() {
    if (!name.trim()) {
      alert('La ragione sociale non può essere vuota.')
      return
    }
    if (!country.trim()) {
      alert('Il paese non può essere vuoto.')
      return
    }
    const patch: Partial<Client> = {
      name: name.trim(),
      client_type: clientType,
      country: country.trim(),
      sector: sector.trim() || null,
      contact_name: contactName.trim() || null,
      contact_role: contactRole.trim() || null,
      contact_email: contactEmail.trim() || null,
      contact_phone: contactPhone.trim() || null,
    }
    // Il campo "Responsabile cliente" resta un permesso a parte (solo
    // dirigente): lo includiamo nel salvataggio solo se chi sta modificando
    // può davvero assegnarlo, altrimenti il valore locale non è mai stato
    // modificabile e non va toccato.
    if (canAssignTechResponsible) {
      patch.tech_responsible_id = techResponsibleId || null
    }
    onChange(patch)
    setEditing(false)
  }

  function handleCancel() {
    resetFields()
    setEditing(false)
  }

  const dealTotal = deals.reduce((sum, d) => sum + Number(d.value_estimate), 0)
  // "Nessun record collegato" = né trattative, né richieste, né appuntamenti
  // risultano collegati (per id o, sui dati più vecchi, per nome) — solo
  // allora è sicuro eliminarlo.
  const linkedTotal = deals.length + requests.length + appointments.length
  const canDelete = canManage && !dealsLoading && linkedTotal === 0
  const timeline = buildTimeline(deals, requests, appointments)

  return (
    <div className="client-detail-body">
      <button type="button" className="detail-back-btn" onClick={onBack}>
        <IconChevronsLeft /> Torna all'elenco
      </button>
      <div className="eyebrow">
        {CLIENT_TYPE_LABELS[client.client_type]} · {client.country}
      </div>
      <div className="client-detail-head">
        {canWrite && editing ? (
          <input
            className="client-detail-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        ) : (
          <h3>{client.name}</h3>
        )}
        <button type="button" className="btn btn-ghost no-print" onClick={() => window.print()}>
          Stampa scheda
        </button>
      </div>

      {canWrite && (
        <div className="client-detail-edit-row no-print">
          {editing ? (
            <>
              <button type="button" className="btn btn-primary" onClick={handleSave}>
                Salva modifiche
              </button>
              <button type="button" className="btn btn-ghost" onClick={handleCancel}>
                Annulla
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-ghost" onClick={() => setEditing(true)}>
              Modifica scheda
            </button>
          )}
        </div>
      )}

      <div className="field-row">
        <label className="field-label">Utente</label>
        <span>{owners.find((p) => p.id === client.owner_id)?.full_name ?? '— Non assegnato —'}</span>
      </div>

      <div className="field-row">
        <label className="field-label">Responsabile cliente</label>
        {canAssignTechResponsible && editing ? (
          <select
            value={techResponsibleId}
            onChange={(e) => setTechResponsibleId(e.target.value)}
          >
            <option value="">— Non assegnato —</option>
            {techOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
          </select>
        ) : (
          <span>{techOptions.find((p) => p.id === client.tech_responsible_id)?.full_name ?? '— Non assegnato —'}</span>
        )}
      </div>

      {canWrite && editing ? (
        <div className="field-row-2">
          <div className="field-row">
            <label className="field-label">Tipo cliente</label>
            <select value={clientType} onChange={(e) => setClientType(e.target.value as ClientType)}>
              {(['conceria', 'distributore', 'azienda_chimica'] as ClientType[]).map((t) => (
                <option key={t} value={t}>
                  {CLIENT_TYPE_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
          <div className="field-row">
            <label className="field-label">Paese</label>
            <input value={country} onChange={(e) => setCountry(e.target.value)} />
          </div>
        </div>
      ) : null}

      {canWrite && editing ? (
        <div className="field-row">
          <label className="field-label">Settore</label>
          <input value={sector} onChange={(e) => setSector(e.target.value)} />
        </div>
      ) : (
        <p className="muted">{client.sector || '—'}</p>
      )}

      <div className="field-row-2">
        <div className="field-row">
          <label className="field-label">Referente</label>
          {canWrite && editing ? (
            <input value={contactName} onChange={(e) => setContactName(e.target.value)} />
          ) : (
            <p className="muted">{client.contact_name || '—'}</p>
          )}
        </div>
        <div className="field-row">
          <label className="field-label">Mansione referente</label>
          {canWrite && editing ? (
            <input value={contactRole} onChange={(e) => setContactRole(e.target.value)} />
          ) : (
            <p className="muted">{client.contact_role || '—'}</p>
          )}
        </div>
      </div>
      <div className="field-row-2">
        <div className="field-row">
          <label className="field-label">Email referente</label>
          {canWrite && editing ? (
            <input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
          ) : (
            <p className="muted">{client.contact_email || '—'}</p>
          )}
        </div>
        <div className="field-row">
          <label className="field-label">Telefono referente</label>
          {canWrite && editing ? (
            <input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
          ) : (
            <p className="muted">{client.contact_phone || '—'}</p>
          )}
        </div>
      </div>

      {client.external_id && <p className="muted">Codice cliente ERP: {client.external_id}</p>}

      {contact && (
        <p className="muted">
          Iscritto al marketing:{' '}
          <span className={'pill ' + (contact.consent_marketing ? 'pill-risolta' : 'pill-nuova')}>
            {contact.consent_marketing ? 'Consenso attivo' : contact.unsubscribed_at ? 'Disiscritto' : 'Nessun consenso'}
          </span>
        </p>
      )}

      {canSeeDeals && (
        <>
          <div className="section-title client-deals-title">
            Cronologia cliente {deals.length > 0 && <span className="muted">· pipeline {currency.format(dealTotal)}</span>}
          </div>
          {dealsLoading && <p className="muted">Caricamento…</p>}
          {!dealsLoading && timeline.length === 0 && (
            <p className="muted">Nessuna trattativa, richiesta o appuntamento collegato a questo cliente.</p>
          )}
          {!dealsLoading && timeline.length > 0 && (
            <div className="client-deals-list">
              {timeline.map((item) => (
                <div key={item.id}>
                  <button
                    type="button"
                    className="client-deal-row-btn"
                    onClick={() => setExpandedTimelineId((id) => (id === item.id ? null : item.id))}
                  >
                    <span className="client-timeline-when muted">
                      {item.date.toLocaleDateString('it-IT', { day: '2-digit', month: 'short' })}
                    </span>
                    <span className="client-timeline-kind muted">{TIMELINE_LABEL[item.kind]}</span>
                    <span>{item.title}</span>
                    <span className={'pill ' + item.badgeClass}>{item.badge}</span>
                    <span className="muted">{item.sub}</span>
                    <span className="muted">{expandedTimelineId === item.id ? '▾' : '▸'}</span>
                  </button>
                  {expandedTimelineId === item.id && (
                    <div className="client-timeline-expand">
                      <TimelineItemDetail item={item} assignees={assignees} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <CommentThread refTable="clients" refId={client.id} refLabel={client.name} />

      {canManage && (
        <div className="client-delete-row">
          {dealsLoading ? (
            <p className="muted">Verifica record collegati…</p>
          ) : canDelete ? (
            <button className="btn btn-ghost client-delete-btn" onClick={onDelete} disabled={deleting}>
              {deleting ? 'Eliminazione…' : 'Elimina cliente'}
            </button>
          ) : (
            <p className="muted">
              Non eliminabile: ha {linkedTotal} record collegati ({deals.length} trattative, {requests.length}{' '}
              richieste, {appointments.length} appuntamenti). Scollega o elimina prima quelli.
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function NewClientForm({
  profile,
  techOptions,
  canAssignTechResponsible,
  onCreated,
}: {
  profile: Profile
  techOptions: Profile[]
  canAssignTechResponsible: boolean
  onCreated: () => void
}) {
  const [name, setName] = useState('')
  const [sector, setSector] = useState('')
  const [clientType, setClientType] = useState<ClientType>('conceria')
  const [country, setCountry] = useState('Italia')
  const [contactName, setContactName] = useState('')
  const [contactRole, setContactRole] = useState('')
  const [contactEmail, setContactEmail] = useState('')
  const [contactPhone, setContactPhone] = useState('')
  const [techResponsibleId, setTechResponsibleId] = useState('')
  const [saving, setSaving] = useState(false)

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    setSaving(true)
    const { error } = await supabase.from('clients').insert({
      name,
      sector: sector || null,
      client_type: clientType,
      country,
      contact_name: contactName || null,
      contact_role: contactRole || null,
      contact_email: contactEmail || null,
      contact_phone: contactPhone || null,
      owner_id: profile.id,
      tech_responsible_id: canAssignTechResponsible ? techResponsibleId || null : null,
    })
    setSaving(false)
    if (error) {
      alert('Non è stato possibile creare il cliente: ' + error.message)
      return
    }
    onCreated()
  }

  return (
    <form className="card panel new-deal-form" onSubmit={handleSubmit}>
      <div className="field-row">
        <label className="field-label">Ragione sociale</label>
        <input value={name} onChange={(e) => setName(e.target.value)} required />
      </div>
      <div className="field-row">
        <label className="field-label">Utente</label>
        <span>{profile.full_name}</span>
      </div>
      {canAssignTechResponsible && (
        <div className="field-row">
          <label className="field-label">Responsabile cliente (facoltativo)</label>
          <select value={techResponsibleId} onChange={(e) => setTechResponsibleId(e.target.value)}>
            <option value="">— Non assegnato —</option>
            {techOptions.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="field-row-2">
        <div className="field-row">
          <label className="field-label">Tipo cliente</label>
          <select value={clientType} onChange={(e) => setClientType(e.target.value as ClientType)}>
            {(['conceria', 'distributore', 'azienda_chimica'] as ClientType[]).map((t) => (
              <option key={t} value={t}>
                {CLIENT_TYPE_LABELS[t]}
              </option>
            ))}
          </select>
        </div>
        <div className="field-row">
          <label className="field-label">Paese</label>
          <input value={country} onChange={(e) => setCountry(e.target.value)} required />
        </div>
      </div>
      <div className="field-row">
        <label className="field-label">Settore (facoltativo)</label>
        <input value={sector} onChange={(e) => setSector(e.target.value)} placeholder="es. Concia, Distribuzione chimica…" />
      </div>
      <div className="field-row-2">
        <div className="field-row">
          <label className="field-label">Referente (facoltativo)</label>
          <input value={contactName} onChange={(e) => setContactName(e.target.value)} placeholder="Nome e cognome" />
        </div>
        <div className="field-row">
          <label className="field-label">Mansione referente (facoltativa)</label>
          <input value={contactRole} onChange={(e) => setContactRole(e.target.value)} placeholder="es. Responsabile acquisti" />
        </div>
      </div>
      <div className="field-row-2">
        <div className="field-row">
          <label className="field-label">Email referente (facoltativa)</label>
          <input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} />
        </div>
        <div className="field-row">
          <label className="field-label">Telefono referente (facoltativo)</label>
          <input value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} />
        </div>
      </div>
      <button className="btn btn-primary" type="submit" disabled={saving}>
        {saving ? 'Creazione…' : 'Crea cliente'}
      </button>
    </form>
  )
}

// ============ Importazione da Excel/CSV ============
// Legge il file interamente nel browser (libreria "xlsx"), lascia scegliere
// a chi importa quale colonna del file corrisponde a quale campo del CRM
// (i nomi delle colonne nell'export del gestionale quasi certamente non
// coincidono con i nostri), mostra un'anteprima e poi scrive i dati in
// Supabase. Se il file ha una colonna con un codice cliente univoco (mappata
// su "external_id"), le importazioni successive aggiornano le righe già
// esistenti invece di duplicarle.

type TargetField =
  | 'name'
  | 'sector'
  | 'clientType'
  | 'country'
  | 'externalId'
  | 'contactName'
  | 'contactRole'
  | 'contactEmail'
  | 'contactPhone'
  | 'techResponsible'

type ColumnMap = Record<TargetField, string>

const EMPTY_MAP: ColumnMap = {
  name: '',
  sector: '',
  clientType: '',
  country: '',
  externalId: '',
  contactName: '',
  contactRole: '',
  contactEmail: '',
  contactPhone: '',
  techResponsible: '',
}

const FIELD_LABELS: Record<TargetField, string> = {
  name: 'Ragione sociale *',
  sector: 'Settore',
  clientType: 'Tipo cliente',
  country: 'Paese',
  externalId: 'Codice cliente ERP (per aggiornamenti futuri)',
  contactName: 'Referente',
  contactRole: 'Mansione referente',
  contactEmail: 'Email referente',
  contactPhone: 'Telefono referente',
  techResponsible: 'Responsabile cliente (assegnabile solo da dirigente)',
}

interface ImportedRow {
  name: string
  sector: string | null
  client_type: ClientType
  country: string
  external_id: string | null
  contact_name: string | null
  contact_role: string | null
  contact_email: string | null
  contact_phone: string | null
  owner_id: string | null
  tech_responsible_id: string | null
}

function guessClientType(raw: string | undefined, fallback: ClientType): ClientType {
  if (!raw) return fallback
  const v = raw.toLowerCase()
  if (v.includes('concer') || v.includes('tannery') || v.includes('tanner')) return 'conceria'
  if (v.includes('distrib') || v.includes('agent')) return 'distributore'
  if (v.includes('chimic') || v.includes('chemical')) return 'azienda_chimica'
  return fallback
}

// Il file importato può solo contenere il NOME del tecnico responsabile (non il
// suo id interno), quindi lo risolviamo cercando una corrispondenza esatta
// (spazi e maiuscole/minuscole ignorati) tra i tecnici esistenti — stesso elenco
// usato dal menu a tendina della creazione manuale. Nessuna corrispondenza
// parziale apposta: evita di assegnare per errore il cliente al tecnico
// sbagliato in caso di nome simile ma diverso.
function findTechResponsible(raw: string, options: Profile[]): Profile | undefined {
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return undefined
  return options.find((p) => p.full_name.trim().toLowerCase() === normalized)
}

function cellToText(value: unknown): string {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

// Gli errori che arrivano da Supabase/Postgres non sono istanze di Error ma
// semplici oggetti ({ message, details, hint, code }): "err instanceof
// Error" è quindi sempre falso e String(err) su un oggetto produce
// "[object Object]", nascondendo il vero motivo del fallimento. Qui
// estraiamo il messaggio reale quando c'è.
function describeSupabaseError(err: unknown): string {
  if (err instanceof Error) return err.message
  if (err && typeof err === 'object') {
    const e = err as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown }
    const parts = [e.message, e.details, e.hint].filter((p): p is string => typeof p === 'string' && p.length > 0)
    if (parts.length > 0) {
      return parts.join(' — ') + (typeof e.code === 'string' ? ` (codice ${e.code})` : '')
    }
  }
  return String(err)
}

async function insertInChunks(rows: ImportedRow[], chunkSize = 300) {
  // Se il file ha più righe con lo stesso "Codice cliente ERP" (external_id),
  // un upsert che le contiene entrambe nello stesso blocco fa fallire
  // Postgres con "ON CONFLICT DO UPDATE command cannot affect row a second
  // time": un INSERT non può toccare due volte la stessa riga in conflitto.
  // Capita spesso con export da gestionali (stesso cliente con più
  // referenti/righe). Qui teniamo solo l'ultima occorrenza di ciascun
  // codice prima di scrivere; le righe senza codice (external_id nullo) non
  // sono mai coinvolte, perché due NULL non generano mai un conflitto.
  const lastIndexByExternalId = new Map<string, number>()
  const deduped: ImportedRow[] = []
  for (const row of rows) {
    if (row.external_id) {
      const existingIndex = lastIndexByExternalId.get(row.external_id)
      if (existingIndex !== undefined) {
        deduped[existingIndex] = row
        continue
      }
      lastIndexByExternalId.set(row.external_id, deduped.length)
    }
    deduped.push(row)
  }

  let written = 0
  for (let i = 0; i < deduped.length; i += chunkSize) {
    const chunk = deduped.slice(i, i + chunkSize)
    // upsert su external_id: righe con external_id nullo non generano mai un
    // conflitto (due NULL non sono mai "uguali" per un vincolo di unicità),
    // quindi funziona sia per la prima importazione sia per gli aggiornamenti.
    const { error } = await supabase.from('clients').upsert(chunk, { onConflict: 'external_id' })
    if (error) throw error
    written += chunk.length
  }
  return written
}

function ImportClientsPanel({
  profile,
  techOptions,
  canAssignTechResponsible,
  onImported,
}: {
  profile: Profile
  techOptions: Profile[]
  canAssignTechResponsible: boolean
  onImported: () => void
}) {
  // Chi importa diventa proprietario dei clienti importati solo se è
  // commerciale (coerente con la RLS: "owner_id = auth.uid() or owner_id is
  // null" — vedi 0038_proprietario_clienti_e_validazione_tecnica.sql); se
  // importa un dirigente/amministrazione, i clienti entrano "non assegnati"
  // e vanno distribuiti a mano dal dettaglio cliente.
  const importOwnerId = profile.department === 'commerciale' && profile.role !== 'dirigente' ? profile.id : null
  const [fileName, setFileName] = useState('')
  const [headers, setHeaders] = useState<string[]>([])
  const [rawRows, setRawRows] = useState<Record<string, unknown>[]>([])
  const [map, setMap] = useState<ColumnMap>(EMPTY_MAP)
  const [defaultClientType, setDefaultClientType] = useState<ClientType>('conceria')
  const [defaultCountry, setDefaultCountry] = useState('Italia')
  const [parsing, setParsing] = useState(false)
  const [importing, setImporting] = useState(false)
  const [parseError, setParseError] = useState('')

  async function handleFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setParseError('')
    setParsing(true)
    setFileName(file.name)
    try {
      const buffer = await file.arrayBuffer()
      const workbook = XLSX.read(buffer, { type: 'array' })
      const firstSheetName = workbook.SheetNames[0]
      const sheet = workbook.Sheets[firstSheetName]
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
      if (rows.length === 0) {
        setParseError('Il file sembra vuoto (nessuna riga sotto l\'intestazione).')
        setHeaders([])
        setRawRows([])
      } else {
        const detectedHeaders = Object.keys(rows[0])
        setHeaders(detectedHeaders)
        setRawRows(rows)
        // Tentativo automatico di riconoscere le colonne più comuni, tanto per
        // partire — resta comunque tutto modificabile prima di importare.
        const auto: ColumnMap = { ...EMPTY_MAP }
        for (const h of detectedHeaders) {
          const low = h.toLowerCase()
          if (!auto.name && /(ragione sociale|denominazione|nome cliente|azienda|company)/.test(low)) auto.name = h
          if (!auto.sector && /(settore|sector)/.test(low)) auto.sector = h
          if (!auto.clientType && /(tipo|categoria|type)/.test(low)) auto.clientType = h
          if (!auto.country && /(paese|country|nazione)/.test(low)) auto.country = h
          if (!auto.externalId && /(codice|cod\.?\s*cliente|id erp|customer id)/.test(low)) auto.externalId = h
          // "Mansione referente" va riconosciuta PRIMA di "Referente" (qui
          // sotto): contiene comunque la parola "referente", quindi se
          // controllata dopo finirebbe assegnata (anche) al nome del
          // referente invece che alla sua mansione.
          if (!auto.contactRole && /(mansione|ruolo referente|qualifica|job title|position)/.test(low)) {
            auto.contactRole = h
          }
          if (!auto.contactName && /(referente|contatto|contact)/.test(low) && !/(mansione|ruolo|qualifica)/.test(low)) {
            auto.contactName = h
          }
          if (!auto.contactEmail && /(email|e-mail|mail)/.test(low)) auto.contactEmail = h
          if (!auto.contactPhone && /(telefono|tel\.?|phone|cellulare)/.test(low)) auto.contactPhone = h
          // "Responsabile cliente" (tecnico assegnato): riconosciuta solo se
          // l'intestazione nomina sia il concetto di "responsabile" sia
          // "cliente" o "tecnico" insieme — mai "responsabile" da solo, che
          // altrimenti intercetterebbe per errore una colonna di mansione
          // referente (es. "Responsabile acquisti", suggerita come esempio
          // proprio in quel campo). Prima mancava qui: a differenza di tutti
          // gli altri campi, l'unico modo per compilarla era accorgersi di
          // mapparla a mano, quindi restava vuota in pratica (richiesta di
          // Andrea, dic 2026: "mancano i campi: Responsabile cliente").
          if (!auto.techResponsible && /(respons[a-z]*\s*cliente|respons[a-z]*.*tecnic|tecnic[a-z]*.*respons)/.test(low)) {
            auto.techResponsible = h
          }
        }
        setMap(auto)
      }
    } catch (err) {
      setParseError(
        'Non riesco a leggere questo file. Controlla che sia un vero file Excel (.xlsx) o CSV esportato dal gestionale. Dettaglio: ' +
          (err instanceof Error ? err.message : String(err))
      )
      setHeaders([])
      setRawRows([])
    }
    setParsing(false)
  }

  function mapRow(row: Record<string, unknown>): ImportedRow | null {
    const name = map.name ? cellToText(row[map.name]) : ''
    if (!name) return null
    return {
      name,
      sector: map.sector ? cellToText(row[map.sector]) || null : null,
      client_type: map.clientType
        ? guessClientType(cellToText(row[map.clientType]), defaultClientType)
        : defaultClientType,
      country: map.country ? cellToText(row[map.country]) || defaultCountry : defaultCountry,
      external_id: map.externalId ? cellToText(row[map.externalId]) || null : null,
      contact_name: map.contactName ? cellToText(row[map.contactName]) || null : null,
      contact_role: map.contactRole ? cellToText(row[map.contactRole]) || null : null,
      contact_email: map.contactEmail ? cellToText(row[map.contactEmail]) || null : null,
      contact_phone: map.contactPhone ? cellToText(row[map.contactPhone]) || null : null,
      tech_responsible_id:
        canAssignTechResponsible && map.techResponsible
          ? findTechResponsible(cellToText(row[map.techResponsible]), techOptions)?.id ?? null
          : null,
      owner_id: importOwnerId,
    }
  }

  const mappedRows = rawRows.map(mapRow)
  const validRows = mappedRows.filter((r): r is ImportedRow => r !== null)
  const skippedCount = mappedRows.length - validRows.length
  const techResponsibleUnmatchedCount =
    canAssignTechResponsible && map.techResponsible
      ? rawRows.filter((row) => {
          const raw = cellToText(row[map.techResponsible])
          return raw.length > 0 && !findTechResponsible(raw, techOptions)
        }).length
      : 0

  async function handleImport() {
    if (validRows.length === 0) return
    setImporting(true)
    try {
      const written = await insertInChunks(validRows)
      alert(
        `Importazione completata: ${written} clienti scritti` +
          (skippedCount > 0 ? ` (${skippedCount} righe saltate perché senza ragione sociale)` : '') +
          (techResponsibleUnmatchedCount > 0
            ? ` (${techResponsibleUnmatchedCount} righe con un responsabile cliente non riconosciuto, importate senza quel campo: verifica che il nome nel file corrisponda esattamente a quello del tecnico nel CRM)`
            : '') +
          '.'
      )
      onImported()
    } catch (err) {
      alert(
        'Importazione interrotta per un errore: ' +
          describeSupabaseError(err) +
          '. Nessuna riga oltre quelle già scritte è stata importata: puoi correggere il file e riprovare, le righe già importate verranno aggiornate invece che duplicate solo se hai mappato un codice cliente ERP.'
      )
    }
    setImporting(false)
  }

  return (
    <div className="card panel import-panel">
      <div className="section-title">Importa clienti da Excel/CSV</div>
      <p className="muted">
        Carica l'export dell'anagrafica dal tuo gestionale, poi indica quale colonna del file
        corrisponde a ciascun campo del CRM. Se il file ha un codice cliente univoco, mappalo su
        "Codice cliente ERP": le prossime importazioni aggiorneranno gli stessi clienti invece di
        duplicarli.
      </p>

      <div className="field-row">
        <label className="field-label">File (.xlsx o .csv)</label>
        <input type="file" accept=".xlsx,.xls,.csv" onChange={handleFile} />
        {fileName && <span className="muted">{fileName}</span>}
      </div>

      {parsing && <p className="muted">Lettura del file…</p>}
      {parseError && <p className="notice-error">{parseError}</p>}

      {headers.length > 0 && (
        <>
          <div className="import-map-grid">
            {(Object.keys(FIELD_LABELS) as TargetField[])
              .filter((field) => field !== 'techResponsible' || canAssignTechResponsible)
              .map((field) => (
              <div className="field-row" key={field}>
                <label className="field-label">{FIELD_LABELS[field]}</label>
                <select
                  value={map[field]}
                  onChange={(e) => setMap((m) => ({ ...m, [field]: e.target.value }))}
                >
                  <option value="">— non mappato —</option>
                  {headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          <div className="field-row-2">
            <div className="field-row">
              <label className="field-label">Tipo cliente di default (se non mappato o riga vuota)</label>
              <select value={defaultClientType} onChange={(e) => setDefaultClientType(e.target.value as ClientType)}>
                {(['conceria', 'distributore', 'azienda_chimica'] as ClientType[]).map((t) => (
                  <option key={t} value={t}>
                    {CLIENT_TYPE_LABELS[t]}
                  </option>
                ))}
              </select>
            </div>
            <div className="field-row">
              <label className="field-label">Paese di default (se non mappato o riga vuota)</label>
              <input value={defaultCountry} onChange={(e) => setDefaultCountry(e.target.value)} />
            </div>
          </div>

          {!map.name && <p className="notice-error">Devi mappare almeno la Ragione sociale per poter importare.</p>}

          {map.name && (
            <>
              <p className="muted">
                Anteprima ({validRows.length} clienti pronti da importare
                {skippedCount > 0 ? `, ${skippedCount} righe saltate perché senza ragione sociale` : ''}
                {techResponsibleUnmatchedCount > 0
                  ? `, ${techResponsibleUnmatchedCount} con responsabile cliente non riconosciuto`
                  : ''}) — prime 5:
              </p>
              <div className="import-preview">
                {validRows.slice(0, 5).map((r, i) => (
                  <div className="import-preview-row" key={i}>
                    <strong>{r.name}</strong>
                    <span className="muted">
                      {CLIENT_TYPE_LABELS[r.client_type]} · {r.country}
                      {r.sector ? ' · ' + r.sector : ''}
                      {r.contact_name ? ' · ' + r.contact_name : ''}
                      {r.tech_responsible_id
                        ? ' · Responsabile: ' +
                          (techOptions.find((p) => p.id === r.tech_responsible_id)?.full_name ?? '')
                        : ''}
                    </span>
                  </div>
                ))}
              </div>
              <button className="btn btn-primary" onClick={handleImport} disabled={importing || validRows.length === 0}>
                {importing ? 'Importazione…' : `Importa ${validRows.length} clienti`}
              </button>
            </>
          )}
        </>
      )}
    </div>
  )
}
