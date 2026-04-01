import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  ArcElement,
  Tooltip,
  Legend,
  Title,
} from "chart.js";
import { Bar, Doughnut } from "react-chartjs-2";
import "./index.css";

ChartJS.register(CategoryScale, LinearScale, BarElement, ArcElement, Tooltip, Legend, Title);

// ── Config ────────────────────────────────────────────────────────
const PIPE_ID = (import.meta && import.meta.env && import.meta.env.VITE_PIPE_ID) || "823783";
const PIPEFY_URL = "https://api.pipefy.com/graphql";
const PIPEFY_TOKEN = (import.meta && import.meta.env && import.meta.env.VITE_PIPEFY_TOKEN) || "";
const POLL_MS = 60000;
const DONE_PHASES = new Set(["Finalizado", "Arquivado", "Concluido", "Concluído", "Finalizado em", "FINALIZADO EM"]);

const ETAPAS = [
  "Caixa de entrada",
  "Analista Selecionado",
  "Hora primeiro contato",
  "Cliente Agendado/Reagendado",
  "Parado",
  "Em Configuração",
  "Finalizado em",
  "Arquivado",
  "Concluído"
];
const ETAPAS_ABR = {
  "Caixa de entrada": "Cx. Entrada",
  "Analista Selecionado": "An. Selec.",
  "Hora primeiro contato": "1º Contato",
  "Cliente Agendado/Reagendado": "Agenda/Reagd",
  "Parado": "Parado",
  "Em Configuração": "Em Config.",
  "Finalizado em": "Finalizado",
  "Arquivado": "Arquivado",
  "Concluído": "Concluído"
};
const CCOR = {
  NFe: "b-nfe",
  "NFe SC": "b-nfesc",
  "Boleto Fácil": "b-bol",
  "Boleto Tradicional": "b-bolt",
  TEF: "b-tef",
  Impressora: "b-imp",
  Etiqueta: "b-eti",
};
const CHEX = {
  NFe: "#2563eb",
  "NFe SC": "#7c3aed",
  "Boleto Fácil": "#0891b2",
  "Boleto Tradicional": "#0369a1",
  TEF: "#15803d",
  Impressora: "#ea580c",
  Etiqueta: "#d97706",
};

const LIM = 4 * 3600000;
const AV20 = 20 * 60000;
const AV10 = 10 * 60000;
const AV05 = 5 * 60000;

// ── Pipefy GraphQL helper ─────────────────────────────────────────
const pipefy = async (query, variables = {}) => {
  const r = await fetch(PIPEFY_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${PIPEFY_TOKEN}`,
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!r.ok) throw new Error(`Pipefy HTTP ${r.status}`);
  const j = await r.json();
  if (j.errors?.length) throw new Error(j.errors[0].message);
  return j.data;
};

// ── Slack Notification Helper ────────────────────────────────────
const notificarSlack = async (card, tipo, minutos = 0) => {
  const rawUrl = (import.meta && import.meta.env && import.meta.env.VITE_SLACK_WEBHOOK) || "";
  if (!rawUrl) return;
  
  // Use Vite proxy to bypass CORS
  const proxyUrl = rawUrl.replace("https://hooks.slack.com", "/slack-webhook");
  
  let textoBlocks = "";
  if (tipo === "NOVO_ATENDIMENTO") {
      textoBlocks = `*🎯 ATENDIMENTO INICIADO!*\n*CLIENTE:* ${card.cli}\n*LICENÇA:* ${card.lic}\n*ANALISTA:* ${card.analista}\n*ETAPA:* ANALISTA SELECIONADO\n*SLA:* RELÓGIO DE 4H INICIADO!`;
  } else if (tipo === "ALERTA_20M") {
      textoBlocks = `*⏰ ATENÇÃO! PRAZO VENCENDO (20MIN)*\n*CLIENTE:* ${card.cli}\n*LICENÇA:* ${card.lic}\n*ANALISTA:* ${card.analista}\n*SLA:* RESTAM APENAS ${minutos} MINUTOS NO SLA DE ANALISTA SELECIONADO!`;
  } else if (tipo === "ALERTA_05M") {
      textoBlocks = `*🚨 CRÍTICO! SLA PRESTES A VENCER (5MIN)*\n*CLIENTE:* ${card.cli}\n*LICENÇA:* ${card.lic}\n*ANALISTA:* ${card.analista}\n*SLA:* RESTAM APENAS ${minutos} MINUTOS!`;
  } else {
      return;
  }
  
  textoBlocks = textoBlocks.toUpperCase();

  const payload = {
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: textoBlocks
        }
      }
    ]
  };

  try {
    fetch(proxyUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    console.error("Slack Webhook error: ", e);
  }
};

// ── Field helpers ─────────────────────────────────────────────────
const fieldVal = (card, ...keys) => {
  if (!card) return "";
  const arr = card.fields || [];
  for (const key of keys) {
    const k = key.toLowerCase().replace(/[:\s]/g, "");
    for (const f of arr) {
      const label = (f.name || "").toLowerCase().replace(/[:\s]/g, "");
      if (
        label === k ||
        label.includes(k) ||
        k.includes(label.slice(0, Math.min(label.length, 15)))
      ) {
        let v = (f.value || "").trim();
        v = v.replace(/^\["(.+)"\]$/, "$1").replace(/^"(.+)"$/, "$1");
        if (v && v !== "[]") return v;
      }
    }
  }
  return "";
};

const parseDate = (val) => {
  if (!val) return null;
  const d = new Date(val);
  if (!isNaN(d.getTime())) return d;
  
  // Handle DD/MM/YYYY HH:mm
  if (typeof val === 'string' && val.includes("/")) {
    const [datePart, timePart] = val.split(" ");
    const [day, month, year] = datePart.split("/");
    const iso = `${year}-${month}-${day}${timePart ? 'T' + timePart : ''}`;
    const d2 = new Date(iso);
    if (!isNaN(d2.getTime())) return d2;
  }
  return null;
};

const getAnalista = (card) => {
  if (!card) return "";
  let name = "";
  if (card.assignees?.length) name = card.assignees[0]?.name || card.assignees[0];
  else {
    const novo = fieldVal(card, "ANALISTA SELECIONADO (NOVO)");
    if (novo) name = novo;
    else {
      const sel = fieldVal(card, "ANALISTA SELECIONADO");
      if (sel) name = sel;
      else {
        const nom = fieldVal(card, "Nome do analista");
        if (nom && !["cliente", "CLIENTE"].includes(nom)) name = nom;
      }
    }
  }
  return typeof name === 'string' ? name.toUpperCase() : "";
};

// ── Formatting ────────────────────────────────────────────────────
const p2 = (n) => String(n).padStart(2, "0");
const fmt = (ms) => {
  if (ms < 0) return "00:00:00";
  const h = Math.floor(ms / 3600000),
    m = Math.floor((ms % 3600000) / 60000),
    s = Math.floor((ms % 60000) / 1000);
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const hr = h % 24;
    return `${d}d ${p2(hr)}:${p2(m)}:${p2(s)}`;
  }
  return `${p2(h)}:${p2(m)}:${p2(s)}`;
};
const fmtM = (ms, etapa) => {
  if (etapa && !etapa.toLowerCase().includes("analista selecionado")) return "—";
  if (!ms || isNaN(ms)) return "—";
  if (ms <= 0) return "Vencido!";
  const h = Math.floor(ms / 3600000),
    m = Math.floor((ms % 3600000) / 60000);
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const hr = h % 24;
    return `${d} dia${d > 1 ? 's' : ''} e ${hr}h`;
  }
  return h > 0 ? `${h}h ${p2(m)}m` : `${m}m ${Math.floor((ms % 60000) / 1000)}s`;
};

// ── Query ─────────────────────────────────────────────────────────
const PIPE_QUERY = `
  query FetchPipe($id: ID!) {
    pipe(id: $id) {
      id name
      phases {
        id name done
        cards(first: 50) {
          edges {
            node {
              id title createdAt
              current_phase { name }
              assignees { id name }
              fields { name value datetime_value }
            }
          }
        }
      }
    }
  }
`;

// ─────────────────────────────────────────────────────────────────
export default function App() {
  const [data, setData] = useState([]);
  const [now, setNow] = useState(new Date());
  const [toastMsg, setToastMsg] = useState(null);
  const [lastSync, setLastSync] = useState(null);
  const [phaseIds, setPhaseIds] = useState({}); // { "Phase Name": "id" }
  const pollRef = useRef(null);
  const seenCards = useRef(new Set()); // IDs de cards já notificados como 'novos'

  // Filters
  const [busca, setBusca] = useState("");
  const [fClas, setFClas] = useState("");
  const [fDem, setFDem] = useState("");
  const [fAnalista, setFAnalista] = useState(() => localStorage.getItem("cat_fAnalista") || "BRUNO"); // Filtro salva no localstorage

  // Modals
  const [alerta, setAlerta] = useState(null); // { tipo, titulo, cli, msg }
  const [modEdit, setModEdit] = useState(null); // edit form data
  const [stageFilter, setStageFilter] = useState(""); 
  const [viewMode, setViewMode] = useState(() => localStorage.getItem("cat_viewMode") || "cards");

  // Form novo
  const [novo, setNovo] = useState({
    lic: "",
    cli: "",
    cel: "",
    horaContato: "",
    clas: "NFe",
    dem: "Alta",
    stat: "Normal",
  });

  const [coment, setComent] = useState(null); // { id, text }
  const [msgAuto, setMsgAuto] = useState(null); // { cli, cel, analista }

  const fLicRef = useRef(null);

  // Relógio e Permissões do Sistema
  useEffect(() => {
    if ("Notification" in window && Notification.permission !== "granted" && Notification.permission !== "denied") {
      Notification.requestPermission();
    }
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const toast = (msg, time = 3000) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), time);
  };

  const audioCtxRef = useRef(null);
  const beep = (freq, dur) => {
    try {
      if (!audioCtxRef.current) {
        audioCtxRef.current = new (window.AudioContext || window.webkitAudioContext)();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") ctx.resume();
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g);
      g.connect(ctx.destination);
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.3, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + dur);
      o.start();
      o.stop(ctx.currentTime + dur);
    } catch (e) {}
  };

  // ── Sync with Pipefy ──────────────────────────────────────────────
  const fetchData = useCallback(async (silent = false) => {
    try {
      const resp = await pipefy(PIPE_QUERY, { id: PIPE_ID });
      if (!resp || !resp.pipe) throw new Error("Resposta inválida do Pipefy");
      
      const pipe = resp.pipe;
      const flat = [];

      const pIds = {};
      (pipe.phases || []).forEach((ph) => {
        if (!ph) return;
        pIds[ph.name] = ph.id;
        const isEncerrado = !!ph.done || Array.from(DONE_PHASES).some(d => d.toLowerCase() === (ph.name || "").toLowerCase());

        (ph.cards?.edges || []).forEach(({ node: c }) => {
          const lic =
            fieldVal(c, "Código da Licença", "licenca") ||
            c.title?.split(" - ")[0]?.trim() ||
            c.id.slice(-6).toUpperCase();
          const cli = fieldVal(c, "Nome do Cliente", "nome") || c.title?.trim() || "";
          let clas = fieldVal(c, "CATEGORIA - CONFIGURAÇÃO", "CATEGORIA - ERRO", "CATEGORIA CHAMADO", "CATEGORIA");
          // Match classification more loosely
          const foundClas = Object.keys(CHEX).find(k => 
            clas.toLowerCase().includes(k.toLowerCase()) || 
            k.toLowerCase().includes(clas.toLowerCase())
          );
          if (foundClas) clas = foundClas;
          else if (!clas || !CCOR[clas]) clas = "NFe";
          const dem = fieldVal(c, "Prioridade").toLowerCase().includes("alta") ? "Alta" : "Média";

          // Use data de criação do card para o tempo em aberto
          // A data do primeiro contato (datetime_value) pode ser usada se o card já avançou,
          // mas para o tempo "Aberto" geral, o createdAt é o mais confiável.
          let dtVal = c.createdAt;
          const fields = c.fields || [];
          const fHora = fields.find((f) => f.name?.toLowerCase().includes("primeiro contato"));
          
          const parsedDate = parseDate(dtVal) || parseDate(fHora?.datetime_value) || parseDate(fHora?.value) || new Date();
          const openedAt = parsedDate.getTime();
          const encerradoEm = isEncerrado ? new Date().getTime() : null; 

          flat.push({
            id: c.id,
            lic,
            cli,
            cel: fieldVal(c, "Telefone Cliente", "telefone")?.replace("+55", "").trim() || "",
            clas,
            dem,
            stat: fieldVal(c, "Situação", "Status") || "Normal",
            etapa: c.current_phase?.name || "Caixa de entrada",
            tentativas: [false, false, false],
            abertoEm: openedAt,
            encerrado: isEncerrado,
            encerradoEm,
            horaContato: fHora?.value || "",
            analista: (getAnalista(c) || "").toUpperCase(),
            comentario: "",
            a20: false,
            a10: false,
            a4h: false,
            aAgd: false,
            a05: false,
            _original: c,
          });
        });
      });
      setPhaseIds(pIds);
 
      // 1. Notificar novos cards em Analista Selecionado com analista
      flat.forEach(c => {
        const stage = c.etapa || "";
        const isAnSel = stage.toLowerCase().includes("analista selecionado");
        const hasAnalista = !!c.analista;
        if (isAnSel && hasAnalista && !seenCards.current.has(c.id)) {
          seenCards.current.add(c.id);
          const isMe = !fAnalista || c.analista === fAnalista;
          if (isMe) {
            setAlerta({ tipo: "aviso", titulo: "🎯 NOVO ATENDIMENTO!", cli: (c.cli || "").toUpperCase(), msg: `LICENÇA: ${c.lic}\nNOVO CARD EM ANALISTA SELECIONADO ATRIBUÍDO.` });
            beep(500, 1.2); 
            if (Notification.permission === "granted") {
              new Notification("🎯 NOVO ATENDIMENTO!", { body: `LICENÇA: ${c.lic} - CLIENTE: ${(c.cli || "").toUpperCase()}` });
            }
            notificarSlack(c, "NOVO_ATENDIMENTO");
          }
        }
      });

      // 2. Mesclar com local storage (Puro)
      setData((prev) => {
        if (!Array.isArray(prev)) prev = [];
        const idMap = new Map(prev.map((i) => [i.id, i]));
        const merged = flat.map((serverCard) => {
          const local = idMap.get(serverCard.id);
          if (local) {
              let nt = Array.isArray(local.tentativas) ? [...local.tentativas] : [false, false, false];
              const wasHoraContato = (local.etapa || "").toLowerCase().includes("hora primeiro contato");
              const isNowHoraContato = (serverCard.etapa || "").toLowerCase().includes("hora primeiro contato");
              if (!wasHoraContato && isNowHoraContato) {
                nt[0] = true;
              }
              return {
                ...serverCard,
                tentativas: nt,
                stat: local.stat || "Normal",
                a05: local.a05 || local.a10 || false,
                a20: local.a20 || false,
                a4h: local.a4h || false,
                aAgd: local.aAgd || false,
              };
          }
          return serverCard;
        });
        localStorage.setItem("cat_v4", JSON.stringify(merged));
        return merged;
      });

      setLastSync(new Date());
      if (!silent) toast(`✅ Pipefy sincronizado!`);
    } catch (e) {
      if (!silent) toast(`⚠ Erro Pipefy: ${e.message}`);
    }
  }, []);

  useEffect(() => {
    // Try to load from LocalStorage first for instant render
    const local = localStorage.getItem("cat_v4");
    if (local) {
      try {
        const parsed = JSON.parse(local);
        if (Array.isArray(parsed)) {
          setData(parsed.filter(Boolean).map(c => ({
            ...c,
            tentativas: Array.isArray(c.tentativas) ? c.tentativas : [false, false, false],
            etapa: c.etapa || "Caixa de entrada",
            clas: c.clas || "NFe",
            dem: c.dem || "Média"
          })));
        }
      } catch (e) {}
    }
    fetchData(false);
  }, [fetchData]);

  // Auto-poll
  useEffect(() => {
    pollRef.current = setInterval(() => fetchData(true), POLL_MS);
    return () => clearInterval(pollRef.current);
  }, [fetchData]);

  // Alertas worker
  useEffect(() => {
    let alertToSet = null;
    let beepToRun = null;
    let notifyToRun = null;

    setData((prev) => {
      if (!Array.isArray(prev)) return [];
      let changed = false;
      const n = [...prev];
      const nowTs = now.getTime();

      n.filter((a) => a && !a.encerrado).forEach((a) => {
        const ab = a.abertoEm;
        const el = nowTs - ab;
        const rest = LIM - el;
        const isMe = !fAnalista || a.analista === fAnalista;
        const isAnSel = (a.etapa || "").toLowerCase().includes("analista selecionado");

        if (isAnSel) {
          if (rest <= AV20 && rest > AV05 && !a.a20) {
            a.a20 = true;
            changed = true;
            if (isMe) {
              const msg = `FALTAM ${Math.ceil(rest / 60000)} MINUTOS PARA O PRAZO DE 4H.`;
              alertToSet = { tipo: "urgente", titulo: "ATENÇÃO — PRAZO!", cli: (a.cli || "").toUpperCase(), msg };
              beepToRun = { freq: 700, dur: 0.8 };
              notifyToRun = { title: "AVISO DE PRAZO", body: `${(a.cli || "").toUpperCase()}: ${msg}` };
              notificarSlack(a, "ALERTA_20M", Math.ceil(rest / 60000));
            }
          }
          if (rest <= AV05 && rest > 0 && !a.a05) {
            a.a05 = true; 
            changed = true;
            if (isMe) {
              const msg = `APENAS ${Math.ceil(rest / 60000)} MINUTOS RESTANTES PARA O PRAZO DE 4H!`;
              alertToSet = { tipo: "urgente", titulo: "PRAZO CRÍTICO!", cli: (a.cli || "").toUpperCase(), msg };
              beepToRun = { freq: 940, dur: 1.2 };
              notifyToRun = { title: "PRAZO CRÍTICO!", body: `${(a.cli || "").toUpperCase()}: ${msg}` };
              notificarSlack(a, "ALERTA_05M", Math.ceil(rest / 60000));
            }
          }
          if (rest <= 0 && !a.a4h) {
            a.a4h = true;
            changed = true;
            if (isMe) {
              const msg = `PRAZO DE 4H VENCIDO! RESOLVA IMEDIATAMENTE.`;
              alertToSet = { tipo: "urgente", titulo: "PRAZO VENCIDO!", cli: (a.cli || "").toUpperCase(), msg };
              beepToRun = { freq: 940, dur: 1.5 };
              notifyToRun = { title: "🚨 PRAZO VENCIDO!", body: `${(a.cli || "").toUpperCase()}: ${msg}` };
            }
          }
        }
        
        if (a.stat === "Agendamento" && !a.aAgd) {
          a.aAgd = true;
          changed = true;
          if (isMe) {
            const msg = `O cliente agora está em status de Agendamento.`;
            alertToSet = { tipo: "aviso", titulo: "Status Agendado", cli: a.cli, msg };
            beepToRun = { freq: 600, dur: 0.8 };
            notifyToRun = { title: "Cliente Agendado", body: `${a.cli}: ${msg}` };
          }
        }
      });
      if (changed) localStorage.setItem("cat_v4", JSON.stringify(n));
      return changed ? n : prev;
    });

    if (alertToSet) setAlerta(alertToSet);
    if (beepToRun) beep(beepToRun.freq, beepToRun.dur);
    if (notifyToRun && window.Notification && Notification.permission === "granted") {
      new Notification(notifyToRun.title, { body: notifyToRun.body });
    }
  }, [now, fAnalista]);

  // ── Actions ───────────────────────────────────────────────────────
  const updateCard = async (id, changes) => {
    setData((p) => {
      const n = p.map((c) => (c.id === id ? { ...c, ...changes } : c));
      localStorage.setItem("cat_v4", JSON.stringify(n));
      return n;
    });

    // Sync to Pipefy if stage changed
    if (changes.etapa && phaseIds[changes.etapa]) {
      try {
        await pipefy(`mutation { moveCardToPhase(input: { card_id: "${id}", destination_phase_id: "${phaseIds[changes.etapa]}" }) { card { id } } }`);
      } catch (e) {
        toast(`⚠ Erro ao mover no Pipefy: ${e.message}`);
      }
    }
  };

  const syncComment = async (id, text) => {
    try {
      await pipefy(`mutation { createComment(input: { card_id: "${id}", text: ${JSON.stringify(text)} }) { comment { id } } }`);
      toast("✅ Sincronizado com Pipefy!");
    } catch (e) {
      toast(`⚠ Erro ao enviar comentário: ${e.message}`);
    }
  };

  const addAt = () => {
    if (!novo.lic || !novo.cli) {
      toast("⚠ Preencha Licença e Cliente");
      return;
    }
    const id = Date.now().toString(); // local ID
    const agora = Date.now();

    setData((p) => {
      const n = [
        {
          id,
          ...novo,
          etapa: ETAPAS[0],
          tentativas: [false, false, false],
          abertoEm: agora,
          encerrado: false,
          a20: false,
          a10: false,
          a4h: false,
        },
        ...p,
      ];
      localStorage.setItem("cat_v4", JSON.stringify(n));
      return n;
    });
    setNovo({ lic: "", cli: "", cel: "", horaContato: "", clas: "NFe", dem: "Alta", stat: "Normal" });
    toast(`✅ Atendimento criado localmente!`);
  };

  const salvarEdit = () => {
    updateCard(modEdit.id, { ...modEdit });
    setModEdit(null);
    toast("✅ Atendimento atualizado!");
  };

  const tent = (id, i) => {
    const a = data.find((x) => x.id === id);
    if (!a || a.encerrado) return;
    const nt = [...a.tentativas];
    nt[i] = !nt[i];
    if (i === 2 && nt[2]) toast("📵 3ª tentativa! Considere encerrar.");
    updateCard(id, { tentativas: nt });
  };

  const limEnc = () => {
    setData((p) => {
      const n = p.filter((x) => !x.encerrado);
      localStorage.setItem("cat_v4", JSON.stringify(n));
      return n;
    });
    toast("🗑 Encerrados removidos do dashboard");
  };

  const copyContactMsg = (a) => {
    const analystName = a.analista || fAnalista || "Bruno Almeida";
    const text = `Primeira tentativa de contato\n\nNome do cliente: ${a.cli}\nCelular: ${a.cel}\nHora: ${now.toLocaleTimeString()}\nAnalista: ${analystName}`;
    navigator.clipboard.writeText(text);
    toast("📋 Mensagem copiada!");
  };

  // ── Derived View Calculations ─────────────────────────────────────
  const prazoInfo = useCallback(
    (a) => {
      if (!a) return { el: 0, rest: 0, pct: 0, cor: "#ccc" };
      const nowTs = (now && typeof now.getTime === 'function') ? now.getTime() : Date.now();
      const ab = a.abertoEm || nowTs;
      const el = a.encerrado ? (a.encerradoEm || nowTs) - ab : nowTs - ab;
      const rest = LIM - el;
      const pct = Math.min(100, Math.round((el / (LIM || 1)) * 100));
      const cor = rest <= AV10 ? "#dc2626" : rest <= AV20 ? "#d97706" : "#15803d";
      return { el, rest, pct, cor };
    },
    [now]
  );

  const filtered = useMemo(() => {
    const b = busca.toLowerCase();
    let res = (data || []).filter((a) => {
      if (!a) return false;
      const mb = !b || (a.cli || "").toLowerCase().includes(b) || (a.lic || "").toLowerCase().includes(b);
      const mc = !fClas || a.clas === fClas;
      const md = !fDem || a.dem === fDem;
      const ma = !fAnalista || a.analista === fAnalista;
      return mb && mc && md && ma && !a.encerrado;
    });

    const pd = { Alta: 0, Média: 1 };
    return res.sort((a, b) => {
      const stageA = (a.etapa || "").toLowerCase();
      const stageB = (b.etapa || "").toLowerCase();
      const isA = stageA.includes("analista selecionado");
      const isB = stageB.includes("analista selecionado");
      if (isA && !isB) return -1;
      if (!isA && isB) return 1;

      if (a.encerrado !== b.encerrado) return a.encerrado ? 1 : -1;
      const pa = pd[a.dem] ?? 2;
      const pb = pd[b.dem] ?? 2;
      if (pa !== pb) return pa - pb;
      return (a.abertoEm || 0) - (b.abertoEm || 0);
    });
  }, [data, busca, fClas, fDem, fAnalista]);

  const memData = useMemo(() => {
    const list = Array.isArray(data) ? data : [];
    if (!fAnalista) return list;
    return list.filter(a => a && a.analista === fAnalista);
  }, [data, fAnalista]);

  // KPIs baseados nos dados globais filtrados PELA PESSOA (Analista)
  const tot = memData.length;
  const abrt = memData.filter((a) => a && !a.encerrado).length;
  const enc = memData.filter((a) => a && a.encerrado).length;
  const alta = memData.filter((a) => a && !a.encerrado && a.dem === "Alta").length;
  const agd = memData.filter((a) => a && !a.encerrado && (a.etapa || "").toLowerCase().includes("agendado")).length;
  const par = memData.filter((a) => a && !a.encerrado && (a.etapa || "").toLowerCase().includes("parado")).length;
  const aVencer = memData.filter((a) => a && !a.encerrado && (a.etapa || "").toLowerCase().includes("analista selecionado")).sort((a, b) => (a.abertoEm || 0) - (b.abertoEm || 0)).slice(0, 5);
  const venc = memData.filter((a) => a && !a.encerrado && (a.etapa || "").toLowerCase().includes("analista selecionado") && (now.getTime() - (a.abertoEm || 0)) >= LIM).length;
  const taxaC = tot ? Math.round((enc / tot) * 100) : 0;
  // Unique list of analistas for the filter
  const analistasList = useMemo(() => {
    const list = Array.isArray(data) ? data : [];
    const s = new Set(list.map((a) => a?.analista).filter(Boolean));
    return Array.from(s).sort();
  }, [data]);

  useEffect(() => {
    if (data.length > 0 && analistasList.length > 0) {
      const current = fAnalista;
      if (!analistasList.includes(current) && current === "BRUNO") {
        const brunoFound = analistasList.find(a => a.toUpperCase().includes("BRUNO"));
        if (brunoFound) {
          setFAnalista(brunoFound);
          localStorage.setItem("cat_fAnalista", brunoFound);
        }
      }
    }
  }, [analistasList, fAnalista, data.length]);

  // Chart info
  const cmT = {};
  Object.keys(CHEX).forEach((c) => (cmT[c] = 0));
  memData.forEach((a) => {
    if (cmT[a.clas] !== undefined) cmT[a.clas]++;
  });

  const sr2 = memData.filter((a) => !a.encerrado && a.tentativas.every((t) => t)).length;

  // ─────────────────────────────────────────────────────────────────
  return (
    <>
        <div className="topbar">
        <div className="topbar-logo">
          <div className="ico">🎯</div>
          <div>
            <div className="topbar-title">Central de Atendimentos</div>
            <div className="topbar-sub">Suporte técnico · Gestão de chamados em tempo real · Pipe #{PIPE_ID}</div>
          </div>
        </div>
        <div className="topbar-right">
          <select 
            value={fAnalista} 
            onChange={(e) => {
              setFAnalista(e.target.value);
              localStorage.setItem("cat_fAnalista", e.target.value);
            }}
            style={{
              background: "rgba(255,255,255,.12)",
              border: "1px solid rgba(255,255,255,.15)",
              color: "#fff",
              borderRadius: "7px",
              padding: "6px 12px",
              outline: "none",
              marginRight: "8px",
              fontFamily: "var(--sans)"
            }}
          >
            <option value="" style={{color: "#000"}}>👤 Todos analistas</option>
            {analistasList.map((an) => (
              <option key={an} value={an} style={{color: "#000"}}>
                {an}
              </option>
            ))}
          </select>
          <button
            onClick={() => fetchData()}
            style={{
              background: "transparent",
              border: "1px solid rgba(255,255,255,.2)",
              color: "#fff",
              borderRadius: "7px",
              padding: "6px 12px",
              cursor: "pointer",
            }}
          >
            ↻ Sincronizar
          </button>
          <div className="clock" style={{ display: 'flex', alignItems: 'center', gap: '8px', boxShadow: '0 0 10px rgba(217, 119, 6, 0.2)' }}>
            {now.toLocaleTimeString("pt-BR")}
            <div style={{
              width: "8px", height: "8px", borderRadius: "50%", background: "var(--green)",
              boxShadow: "0 0 8px var(--green)", animation: "pulse 2s infinite"
            }} title="Ao vivo"/>
          </div>
          <button
            className="btn-novo"
            onClick={() => {
              fLicRef.current?.focus();
              window.scrollTo({ top: 0, behavior: "smooth" });
            }}
          >
            ＋ Novo atendimento
          </button>
        </div>
      </div>

      <main>
        {/* KPIs & TOP 5 */}
        <div className="kpis-grid">
          <div className="kpi gold">
            <div className="kpi-label">Aguardando Atend.</div>
            <div className="kpi-val">{abrt}</div>
            <div className="kpi-sub">Seus chamados abertos</div>
          </div>
          <div className="kpi" style={{ "--kc": "var(--red)" }}>
            <div className="kpi-label">Alta Demanda</div>
            <div className="kpi-val">{alta}</div>
            <div className="kpi-sub">Prioridade Máxima</div>
          </div>
          <div className="kpi" style={{ "--kc": "var(--yellow)" }}>
            <div className="kpi-label">A vencer prazo</div>
            <div className="kpi-val">{aVencer.length}</div>
            <div className="kpi-sub">Fase: Analista Selec.</div>
          </div>

          <div className="top5-panel">
            <div className="top5-hdr">Próximos a Vencer (4h) ⌛</div>
            {aVencer.map(t => {
              const { rest } = prazoInfo(t);
              return (
                <div className="top5-row" key={t.id}>
                  <span className="top5-cli" title={`${t.lic} - ${t.cli}`}>{t.lic} | {t.cli.slice(0, 10)}</span>
                  <span className="top5-val" style={{ color: rest < 0 ? 'var(--red)' : 'inherit' }}>{fmtM(rest, t.etapa)}</span>
                </div>
              );
            })}
            {aVencer.length === 0 && (
              <div style={{color: 'var(--text-main)', fontSize: '.85rem', marginTop: '10px'}}>Nenhum no prazo de 4h.</div>
            )}
          </div>
        </div>

        {/* Filtros */}
        <div className="filtros">
          <input
            type="text"
            placeholder="🔍 Buscar licença ou cliente..."
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
          />
          <select value={fClas} onChange={(e) => setFClas(e.target.value)}>
            <option value="">Todas classificações</option>
            {Object.keys(CHEX).map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
          <select value={fDem} onChange={(e) => setFDem(e.target.value)}>
            <option value="">Toda demanda</option>
            <option value="Alta">🔴 Alta</option>
            <option value="Média">🟡 Média</option>
          </select>
          <button className="btn-lim" onClick={limEnc}>
            🗑 Limpar encerrados
          </button>
          <div className="view-mode-toggle" style={{ marginLeft: "auto", display: "flex", background: "var(--panel-dark)", borderRadius: "8px", padding: "4px", border: "1px solid var(--border)" }}>
            <button 
              onClick={() => { setViewMode("cards"); localStorage.setItem("cat_viewMode", "cards"); }}
              style={{ padding: "6px 14px", borderRadius: "6px", cursor: "pointer", border: "none", fontWeight: 600, fontSize: "0.85rem", background: viewMode === "cards" ? "var(--gold)" : "transparent", color: viewMode === "cards" ? "var(--bg)" : "var(--text-light)", transition: "all 0.2s" }}
            >
              🗂 Cards
            </button>
            <button 
              onClick={() => { setViewMode("table"); localStorage.setItem("cat_viewMode", "table"); }}
              style={{ padding: "6px 14px", borderRadius: "6px", cursor: "pointer", border: "none", fontWeight: 600, fontSize: "0.85rem", background: viewMode === "table" ? "var(--gold)" : "transparent", color: viewMode === "table" ? "var(--bg)" : "var(--text-light)", transition: "all 0.2s" }}
            >
              📋 Tabela
            </button>
          </div>
        </div>

        {/* Tabela ou Cards */}
        <div className="tbl-panel">
          <div className="tbl-hdr">
            <span>
              📋 Atendimentos &nbsp;
              <span style={{ fontWeight: 400, fontFamily: "var(--mono)", fontSize: ".8rem" }}>
                {filtered.length} registro(s)
              </span>
            </span>
            <span style={{ fontSize: ".72rem", color: "var(--gray)", fontWeight: 400 }}>
              ↑ Alta demanda · ↑ Maior espera
            </span>
          </div>
          <div className="tbl-wrap">
            {viewMode === "table" && (
            <table>
              <thead>
                <tr>
                  <th>Licença</th>
                  <th>Cliente</th>
                  <th>Analista</th>
                  <th>Celular</th>
                  <th>Classificação</th>
                  <th>Demanda</th>
                  <th>Etapa</th>
                  <th>Tentativas</th>
                  <th>Tempo Aberto</th>
                  <th>Prazo 4h</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr className="empty-row">
                    <td colSpan="11">Nenhum atendimento encontrado.</td>
                  </tr>
                ) : (
                  filtered.map((a) => {
                    const { el, rest, pct, cor } = prazoInfo(a);
                    const isVencido = rest < 0;
                    const tc = a.encerrado
                      ? "t-enc"
                      : isVencido
                      ? "t-venc"
                      : rest <= AV10
                      ? "t-urg"
                      : rest <= AV20
                      ? "t-av"
                      : "t-ok";

                    let rowCls = "";
                    if (a.encerrado) rowCls = "enc-row";
                    else if (a.stat === "Agendamento") rowCls = "agd-row";
                    else if (a.stat === "Parado") rowCls = "par-row";
                    else if (a.dem === "Alta") rowCls = "alta-row";
                    else rowCls = "med-row";

                    return (
                      <tr key={a.id} className={rowCls}>
                        <td className="licenca-cell">
                          <button className="copy-btn-small" onClick={() => copyContactMsg(a)} title="Copiar Mensagem">📋</button>
                          {a.lic}
                        </td>
                        <td className="cliente-cell" title={a.cli || ""}>
                          {(a.cli || "").slice(0, 10)}
                        </td>
                        <td
                          style={{
                            fontSize: ".85rem",
                            maxWidth: 120,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                          title={a.analista}
                        >
                          {a.analista || "—"}
                        </td>
                        <td className="celular-cell">
                          {a.cel || "—"}
                          <button 
                            className="ab" 
                            style={{ padding: '0 4px', fontSize: '0.7rem' }} 
                            onClick={() => setModEdit({ ...a })}
                          >✏️</button>
                        </td>
                        <td>
                          <span className={`badge ${CCOR[a.clas] || "b-nfe"}`}>{a.clas}</span>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <span 
                            title={a.dem}
                            style={{ 
                              display: 'inline-block', 
                              width: '12px', 
                              height: '12px', 
                              borderRadius: '50%', 
                              background: a.dem === "Alta" ? "var(--red)" : "var(--yellow)" 
                            }} 
                          />
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>
                          {a.encerrado ? (
                            <span style={{ fontSize: ".84rem", color: "var(--gray)" }}>{ETAPAS_ABR[a.etapa] || a.etapa}</span>
                          ) : (
                            <select
                              className="isel"
                              value={a.etapa}
                              onChange={(e) => {
                                const newEtapa = e.target.value;
                                let changes = { etapa: newEtapa };
                                
                                const oldIsAnSel = (a.etapa || "").toLowerCase().includes("analista selecionado");
                                const newIsHoraContato = newEtapa.toLowerCase().includes("hora primeiro contato");
                                
                                if (oldIsAnSel && newIsHoraContato) {
                                  setMsgAuto({ id: a.id, cli: a.cli, cel: a.cel, analista: a.analista || fAnalista || "Bruno Almeida" });
                                }
                                
                                if (newIsHoraContato) {
                                  const nt = [...a.tentativas];
                                  nt[0] = true;
                                  changes.tentativas = nt;
                                }
                                
                                updateCard(a.id, changes);
                              }}
                            >
                              {ETAPAS.map((e) => (
                                <option key={e} value={e}>{ETAPAS_ABR[e] || e}</option>
                              ))}
                              {!ETAPAS.includes(a.etapa) && <option value={a.etapa}>{a.etapa}</option>}
                            </select>
                          )}
                        </td>
                        <td>
                          <div className="tw">
                            {[0, 1, 2].map((i) => {
                               let btnCls = "tb";
                               let txt = i + 1;
                               const isAnSel = (a.etapa || "").toLowerCase().includes("analista selecionado");
                               const isHoraContato = (a.etapa || "").toLowerCase().includes("hora do primeiro contato");
                               const ela = now.getTime() - a.abertoEm;
                               
                               if (i === 0) {
                                 if (isHoraContato) {
                                   const isLate = ela > 8 * 3600000;
                                   btnCls += isLate ? " ck-auto-late" : " ck-auto-ok";
                                   txt = "✓";
                                 } else {
                                   if (a.tentativas[i]) btnCls += " ck";
                                 }
                               } else if (i === 1) {
                                 const isLate = ela > 16 * 3600000;
                                 if (a.tentativas[i]) btnCls += " ck";
                                 else if (isLate && !a.encerrado) btnCls += " ck-auto-late";
                               } else {
                                 if (a.tentativas[i]) btnCls += " ck";
                                }

                               return (
                                  <button
                                    key={i}
                                    className={btnCls}
                                    onClick={() => { if (!isAnSel && !(i === 0 && isHoraContato)) tent(a.id, i); }}
                                    style={{ cursor: isAnSel ? "not-allowed" : "pointer", opacity: isAnSel ? 0.4 : 1 }}
                                    title={isAnSel ? "Não disponível em Analista Selecionado" : i === 0 && isHoraContato ? "Contatado" : "Marcar tentativa"}
                                  >
                                    {txt}
                                  </button>
                                );
                            })}
                          </div>
                        </td>
                        <td className={`tc ${tc}`}>{fmt(el)}</td>
                        <td>
                          {(a.etapa || "").toLowerCase().includes("analista selecionado") && !a.encerrado ? (
                            <div className="pw">
                              <div className="pb">
                                <div
                                  className="pf"
                                  style={{ width: `${pct}%`, background: cor }}
                                />
                              </div>
                              <span className="pt" style={{ color: cor }}>
                                {fmtM(rest, a.etapa)}
                              </span>
                            </div>
                          ) : "—"}
                        </td>
                        <td>
                          <button className="ab" onClick={() => setComent({ id: a.id, text: a.comentario || "" })} title="Comentário">
                            💬
                          </button>
                          <button className="ab" onClick={() => setModEdit({ ...a })} title="Editar">
                            ✏️
                          </button>
                          {a.encerrado ? (
                            <button
                              className="ab reab-btn"
                              onClick={() => {
                                updateCard(a.id, { etapa: "Analista selecionado", encerrado: false, encerradoEm: null });
                                toast("🔓 Reaberto #" + a.id);
                              }}
                            >
                              ↩
                            </button>
                          ) : (
                            <button
                              className="ab enc-btn"
                              onClick={() => {
                                updateCard(a.id, { etapa: "Finalizado", encerrado: true, encerradoEm: Date.now() });
                                toast("🔒 Encerrado #" + a.id);
                              }}
                              title="Encerrar"
                            >
                              ✕
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
            )}
            {viewMode === "cards" && (
              <div className="card-grid">
                {filtered.length === 0 ? (
                  <div className="empty-row" style={{ gridColumn: "1 / -1", textAlign: "center", padding: "20px" }}>Nenhum atendimento encontrado.</div>
                ) : (
                  filtered.map((a) => {
                    const { el, rest, pct, cor } = prazoInfo(a);
                    const isVencido = rest < 0;
                    const tc = a.encerrado ? "t-enc" : isVencido ? "t-venc" : rest <= AV10 ? "t-urg" : rest <= AV20 ? "t-av" : "t-ok";
                    let rowCls = "att-card";
                    if (a.encerrado) rowCls += " enc-card";
                    else if (a.stat === "Agendamento") rowCls += " agd-card";
                    else if (a.stat === "Parado") rowCls += " par-card";
                    else if (a.dem === "Alta") rowCls += " alta-card";

                    const ela = now.getTime() - (a.abertoEm || 0);

                    return (
                      <div key={a.id} className={rowCls}>
                        <div className="card-top">
                          <div className="card-cli" title={a.cli || ""}>{(a.cli || "").slice(0, 18)}</div>
                          <div className="card-top-actions">
                            <span 
                              title={a.dem}
                              style={{ 
                                display: 'inline-block', 
                                width: '10px', 
                                height: '10px', 
                                borderRadius: '50%', 
                                background: a.dem === "Alta" ? "var(--red)" : "var(--yellow)",
                                marginRight: "6px"
                              }} 
                            />
                            <button className="copy-btn-small" onClick={() => copyContactMsg(a)} title="Copiar Mensagem">📋</button>
                          </div>
                        </div>
                        <div className="card-info">
                          <div className="card-inf-item"><span className="card-lbl">Licença</span> <span style={{fontWeight: 700, fontFamily: "var(--mono)"}}>{a.lic}</span></div>
                          <div className="card-inf-item"><span className="card-lbl">Celular</span> <span style={{display: "flex", gap: "4px", alignItems:"center"}}>{a.cel || "—"} <button className="ab" style={{ padding: '0 4px', fontSize: '0.7rem', margin: 0 }} onClick={() => setModEdit({ ...a })}>✏️</button></span></div>
                          <div className="card-inf-item"><span className="card-lbl">Analista</span> <span style={{whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "120px"}} title={a.analista}>{a.analista || "—"}</span></div>
                          <div className="card-inf-item"><span className="card-lbl">Clas.</span> <span className={`badge ${CCOR[a.clas] || "b-nfe"}`}>{a.clas}</span></div>
                        </div>
                        
                        <div className="card-mid">
                          <div className="card-lbl" style={{ marginBottom: "6px" }}>Etapa Atual</div>
                          {a.encerrado ? (
                            <div style={{ fontSize: ".84rem", color: "var(--gray)", padding: "4px 0", marginBottom: "8px" }}>{ETAPAS_ABR[a.etapa] || a.etapa}</div>
                          ) : (
                            <select
                              className="isel"
                              style={{ marginBottom: "12px" }}
                              value={a.etapa}
                              onChange={(e) => {
                                const newEtapa = e.target.value;
                                let changes = { etapa: newEtapa };
                                const oldIsAnSel = (a.etapa || "").toLowerCase().includes("analista selecionado");
                                const newIsHoraContato = newEtapa.toLowerCase().includes("hora primeiro contato");
                                if (oldIsAnSel && newIsHoraContato) setMsgAuto({ id: a.id, cli: a.cli, cel: a.cel, analista: a.analista || fAnalista || "Bruno Almeida" });
                                if (newIsHoraContato) changes.tentativas = [true, ...a.tentativas.slice(1)];
                                updateCard(a.id, changes);
                              }}
                            >
                              {ETAPAS.map((e) => (<option key={e} value={e}>{ETAPAS_ABR[e] || e}</option>))}
                              {!ETAPAS.includes(a.etapa) && <option value={a.etapa}>{a.etapa}</option>}
                            </select>
                          )}
                          
                          <div className="card-lbl" style={{ marginTop: "4px", marginBottom: "6px" }}>Tentativas</div>
                          <div className="tw" style={{ marginBottom: "4px" }}>
                            {[0, 1, 2].map((i) => {
                               let btnCls = "tb";
                               let txt = i + 1;
                               const isAnSel = (a.etapa || "").toLowerCase().includes("analista selecionado");
                               const isHoraContato = (a.etapa || "").toLowerCase().includes("hora do primeiro contato");
                               
                               if (i === 0) {
                                 if (isHoraContato) {
                                   btnCls += ela > 8 * 3600000 ? " ck-auto-late" : " ck-auto-ok";
                                   txt = "✓";
                                 } else if (a.tentativas[i]) btnCls += " ck";
                               } else if (i === 1) {
                                 if (a.tentativas[i]) btnCls += " ck";
                                 else if (ela > 16 * 3600000 && !a.encerrado) btnCls += " ck-auto-late";
                               } else if (a.tentativas[i]) btnCls += " ck";

                               return (
                                  <button
                                    key={i}
                                    className={btnCls}
                                    onClick={() => { if (!isAnSel && !(i === 0 && isHoraContato)) tent(a.id, i); }}
                                    style={{ cursor: isAnSel ? "not-allowed" : "pointer", opacity: isAnSel ? 0.4 : 1 }}
                                    title={isAnSel ? "Não disponível" : i === 0 && isHoraContato ? "Contatado" : "Marcar"}
                                  >
                                    {txt}
                                  </button>
                                );
                            })}
                          </div>
                        </div>

                        <div className="card-bottom">
                          <div className="card-prazo-wrap">
                            <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "8px" }}>
                              <span className="card-lbl">Tempo Aberto</span>
                              <span className={`tc ${tc}`}>{fmt(el)}</span>
                            </div>
                            {(a.etapa || "").toLowerCase().includes("analista selecionado") && !a.encerrado ? (
                              <div className="pw" style={{ width: "100%" }}>
                                <div className="pb"><div className="pf" style={{ width: `${pct}%`, background: cor }} /></div>
                                <span className="pt" style={{ color: cor }}>{fmtM(rest, a.etapa)}</span>
                              </div>
                            ) : (
                               <div style={{ fontSize: "0.75rem", color: "var(--gray)", textAlign: "right" }}>—</div>
                            )}
                          </div>
                          
                          <div className="card-actions-row">
                            <button className="ab" onClick={() => setComent({ id: a.id, text: a.comentario || "" })} title="Comentário">💬</button>
                            <button className="ab" onClick={() => setModEdit({ ...a })} title="Editar">✏️</button>
                            {a.encerrado ? (
                              <button className="ab reab-btn" onClick={() => { updateCard(a.id, { etapa: "Analista selecionado", encerrado: false, encerradoEm: null }); toast("🔓 Reaberto"); }}>↩</button>
                            ) : (
                              <button className="ab enc-btn" onClick={() => { updateCard(a.id, { etapa: "Finalizado", encerrado: true, encerradoEm: Date.now() }); toast("🔒 Encerrado"); }}>✕</button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        </div>

        {/* Form - Movido para Baixo */}
        <div className="form-panel">
          <div className="form-hdr">➕ Cadastrar Novo Atendimento Manual</div>
          <div className="form-body">
            <div className="form-row">
              <div className="fg" style={{ flex: "0 0 110px" }}>
                <label>Licença</label>
                <input
                  type="text"
                  placeholder="Ex: 12345"
                  ref={fLicRef}
                  value={novo.lic}
                  onChange={(e) => setNovo({ ...novo, lic: e.target.value })}
                />
              </div>
              <div className="fg" style={{ flex: "1", minWidth: 160 }}>
                <label>Cliente</label>
                <input
                  type="text"
                  value={novo.cli}
                  onChange={(e) => setNovo({ ...novo, cli: e.target.value })}
                  placeholder="Nome do cliente"
                />
              </div>
              <div className="fg" style={{ flex: "0 0 150px" }}>
                <label>Celular</label>
                <input
                  type="text"
                  value={novo.cel}
                  onChange={(e) => setNovo({ ...novo, cel: e.target.value })}
                  placeholder="(99) 99999-9999"
                />
              </div>
              <div className="fg" style={{ flex: "0 0 125px" }}>
                <label>1º Contato (hora)</label>
                <input
                  type="time"
                  title="Hora do primeiro contato — define prazo de 4h"
                  value={novo.horaContato}
                  onChange={(e) => setNovo({ ...novo, horaContato: e.target.value })}
                />
                <div className="hora-hint">Hora que chamou</div>
              </div>
              <div className="fg" style={{ flex: "0 0 165px" }}>
                <label>Classificação</label>
                <select value={novo.clas} onChange={(e) => setNovo({ ...novo, clas: e.target.value })}>
                  {Object.keys(CHEX).map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div className="fg" style={{ flex: "0 0 120px" }}>
                <label>Demanda</label>
                <select value={novo.dem} onChange={(e) => setNovo({ ...novo, dem: e.target.value })}>
                  <option value="Alta">🔴 Alta</option>
                  <option value="Média">🟡 Média</option>
                </select>
              </div>
              <button className="btn-add" onClick={addAt}>
                Adicionar ＋
              </button>
            </div>
          </div>
        </div>

        {/* Dashboard Analytics */}
        <div className="dash-grid">
          <div className="dc">
            <div className="dt">
              🚨 Alertas Ativos
              {memData.filter((a) => !a.encerrado && LIM - (now.getTime() - a.abertoEm) <= AV10).length > 0 && (
                <span
                  style={{
                    background: "var(--red)",
                    color: "#fff",
                    borderRadius: 10,
                    padding: "1px 7px",
                    fontSize: ".65rem",
                    fontWeight: 700,
                    marginLeft: 4,
                  }}
                >
                  {memData.filter((a) => !a.encerrado && LIM - (now.getTime() - a.abertoEm) <= AV10).length}
                </span>
              )}
            </div>
            <div id="d-alertas">
              {memData.filter((a) => !a.encerrado && now.getTime() - a.abertoEm >= LIM).map((a) => (
                <div key={a.id} className="ai crit">
                  <div className="ai-top">
                    <span className="ai-nome">🚨 {a.cli}</span>
                    <span
                      style={{
                        fontFamily: "var(--mono)",
                        fontSize: ".75rem",
                        color: "var(--red)",
                        fontWeight: 700,
                      }}
                    >
                      VENCIDO
                    </span>
                  </div>
                  <div className="ai-sub">
                    {a.lic} · Prazo de 4h ultrapassado
                  </div>
                </div>
              ))}
              {memData.filter(
                (a) =>
                  !a.encerrado &&
                  LIM - (now.getTime() - a.abertoEm) <= AV10 &&
                  LIM - (now.getTime() - a.abertoEm) > 0
              ).map((a) => (
                <div key={a.id} className="ai crit">
                  <div className="ai-top">
                    <span className="ai-nome">⏰ {a.cli}</span>
                    <span
                      style={{
                        fontFamily: "var(--mono)",
                        fontSize: ".75rem",
                        color: "var(--red)",
                        fontWeight: 700,
                      }}
                    >
                      {fmtM(LIM - (now.getTime() - a.abertoEm))}
                    </span>
                  </div>
                  <div className="ai-sub">
                    {a.lic} · Crítico!
                  </div>
                </div>
              ))}
              {memData.filter((a) => !a.encerrado && a.tentativas.every((t) => t)).map((a) => (
                <div key={a.id} className="ai wav">
                  <div className="ai-top">
                    <span className="ai-nome">📵 {a.cli}</span>
                    <span style={{ fontSize: ".75rem", color: "var(--yellow)" }}>3 tentativas</span>
                  </div>
                  <div className="ai-sub">
                    {a.lic} · Sem resposta do cliente
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="dc">
            <div className="dt">📊 Volume por Classificação</div>
            <div id="d-clas">
              {Object.entries(cmT)
                .filter(([, n]) => n > 0)
                .map(([c, n]) => {
                  const maxC = Math.max(...Object.values(cmT), 1);
                  return (
                    <div className="cbar" key={c}>
                      <span style={{ minWidth: 115, fontSize: ".84rem" }}>{c}</span>
                      <div className="cbar-track">
                        <div
                          className="cbar-fill"
                          style={{
                            width: `${Math.round((n / maxC) * 100)}%`,
                            background: CHEX[c] || "#6b7280",
                          }}
                        />
                      </div>
                      <span className="cbar-num">{n}</span>
                    </div>
                  );
                })}
            </div>
          </div>
          <div className="dc">
            <div className="dt">🔥 Alta Demanda — Em Aberto</div>
            <div id="d-alta">
              {filtered
                .filter((a) => !a.encerrado && a.dem === "Alta")
                .slice(0, 4)
                .map((a) => {
                  const { el, rest, cor } = prazoInfo(a);
                  return (
                    <div
                      key={a.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        padding: ".5rem 0",
                        borderBottom: "1px solid var(--border)",
                        fontSize: ".86rem",
                      }}
                    >
                      <div>
                        <div style={{ fontWeight: 700 }}>{a.cli}</div>
                        <div style={{ fontSize: ".77rem", color: "var(--gray)" }}>
                          {a.lic} ·{" "}
                          <span className={`badge ${CCOR[a.clas] || "b-nfe"}`} style={{ fontSize: ".68rem" }}>
                            {a.clas}
                          </span>
                        </div>
                      </div>
                      <div style={{ textAlign: "right" }}>
                        <div
                          style={{
                            fontFamily: "var(--mono)",
                            fontSize: ".82rem",
                            fontWeight: 700,
                            color: cor,
                          }}
                        >
                          {fmtM(rest)}
                        </div>
                        <div style={{ fontSize: ".72rem", color: "var(--gray)" }}>{fmt(el)}</div>
                      </div>
                    </div>
                  );
                })}
            </div>
          </div>
          <div className="dc">
            <div className="dt">📈 Atendimentos por Tipo</div>
            <div style={{ height: "200px", display: "flex", alignItems: "center", justifyContent: "center", border: "1px dashed var(--border)" }}>
              {/* <Bar
                data={{
                  labels: Object.keys(cmT),
                  datasets: [
                    {
                      label: "Classificação",
                      data: Object.values(cmT),
                      backgroundColor: Object.keys(cmT).map((c) => CHEX[c] + "33"),
                      borderColor: Object.keys(cmT).map((c) => CHEX[c]),
                      borderWidth: 2,
                      borderRadius: 6,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  plugins: { legend: { display: false } },
                  scales: {
                    x: { ticks: { font: { size: 11 } }, grid: { display: false } },
                    y: { ticks: { font: { size: 11 }, stepSize: 1 }, grid: { color: "#f0f0f0" } },
                  },
                }}
              /> */}
              <span style={{ color: "var(--gray)", fontSize: ".8rem" }}>Gráfico temporariamente desativado</span>
            </div>
          </div>
          <div className="dc">
            <div className="dt">⭕ Distribuição de Status</div>
            <div style={{ height: "200px", display: "flex", justifyContent: "center", alignItems: "center", border: "1px dashed var(--border)" }}>
              {/* <Doughnut
                data={{
                  labels: ["Abertos", "Encerrados", "Agendado", "Parado", "Sem resp."],
                  datasets: [
                    {
                      data: [abrt, enc, agd, par, sr2],
                      backgroundColor: ["#eff6ff", "#f0fdf4", "#dbeafe", "#faf5ff", "#fef2f2"],
                      borderColor: ["#2563eb", "#15803d", "#3b82f6", "#7c3aed", "#dc2626"],
                      borderWidth: 2,
                    },
                  ],
                }}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  cutout: "62%",
                  plugins: { legend: { position: "right", labels: { font: { size: 11 }, padding: 10 } } },
                }}
              /> */}
              <span style={{ color: "var(--gray)", fontSize: ".8rem" }}>Gráfico temporariamente desativado</span>
            </div>
          </div>
          <div className="dc">
            <div className="dt">⏱ Métricas de Desempenho</div>
            <div id="d-met">
              <div className="mrow">
                <span style={{ color: "var(--gray)" }}>Taxa de conclusão</span>
                <span style={{ fontWeight: 700, color: taxaC >= 70 ? "var(--green)" : "var(--yellow)" }}>
                  {taxaC}%
                </span>
              </div>
              <div className="mrow">
                <span style={{ color: "var(--gray)" }}>Chamados carregados</span>
                <span style={{ fontFamily: "var(--mono)", fontWeight: 700 }}>{tot}</span>
              </div>
              <div className="mrow">
                <span style={{ color: "var(--gray)" }}>Sem resposta (3 tent.)</span>
                <span style={{ fontWeight: 700, color: "var(--red)" }}>{sr2}</span>
              </div>
              <div className="mrow">
                <span style={{ color: "var(--gray)" }}>Agendamentos ativos</span>
                <span style={{ fontWeight: 700, color: "var(--blue)" }}>{agd}</span>
              </div>
              <div className="mrow">
                <span style={{ color: "var(--gray)" }}>Parados aguardando</span>
                <span style={{ fontWeight: 700, color: "var(--purple)" }}>{par}</span>
              </div>
              <div className="mrow">
                <span style={{ color: "var(--gray)" }}>Prazo vencido (abertos)</span>
                <span style={{ fontWeight: 700, color: "var(--red)" }}>{venc}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Mensagens Prontas */}
        <div className="msg-templates">
          <h3>📋 Mensagens Rápidas</h3>
          <div className="msg-grid">
            <div className="msg-card">
              <div className="msg-card-hdr">
                <span>Tentativa de contato</span>
                <button 
                  onClick={() => {
                    const text = `Primeira tentativa de contato\n\nNome do cliente: \nCelular: \nHora: ${now.toLocaleTimeString()}\nAnalista: Bruno Almeida`;
                    navigator.clipboard.writeText(text);
                    toast("📋 Copiado!");
                  }}
                >📋</button>
              </div>
              <pre>
                Primeira tentativa de contato{"\n\n"}
                Nome do cliente: ____________________ {"\n"}
                Celular: ____________________ {"\n"}
                Hora: {now.toLocaleTimeString()} {"\n"}
                Analista: Bruno Almeida
              </pre>
            </div>
          </div>
        </div>
      </main>

      {/* TOAST EVENT */}
      <div id="toast" className={toastMsg ? "show" : ""}>
        {toastMsg}
      </div>

      {/* MODAL ALERTA */}
      <div id="modal-alerta" className={alerta ? "show" : ""}>
        {alerta && (
          <div className={`modal-box ${alerta.tipo}`}>
            <div className="modal-icon">{alerta.tipo === "urgente" ? "🚨" : "⏰"}</div>
            <div className="modal-titulo">{alerta.titulo}</div>
            <div className="modal-cliente">👤 {alerta.cli}</div>
            <div className="modal-msg">{alerta.msg}</div>
            <button className="modal-btn" onClick={() => setAlerta(null)}>
              Entendido ✓
            </button>
          </div>
        )}
      </div>

      {/* MODAL COMENTÁRIO */}
      <div id="modal-coment" className={coment ? "show" : ""}>
        {coment && (
          <div className="edit-box">
            <h3>💬 Comentário do Atendimento</h3>
            <textarea 
              value={coment.text}
              onChange={(e) => setComent({ ...coment, text: e.target.value })}
              style={{ width: '100%', height: '120px', padding: '10px', borderRadius: '8px', border: '1px solid var(--border)', marginTop: '10px' }}
              placeholder="Escreva algo sobre este atendimento..."
            />
            <div className="edit-actions">
              <button className="btn-cancel" onClick={() => setComent(null)}>Cancelar</button>
              <button className="btn-save" onClick={() => {
                updateCard(coment.id, { comentario: coment.text });
                setComent(null);
                toast("✅ Comentário salvo!");
              }}>Salvar</button>
            </div>
          </div>
        )}
      </div>

      {/* MODAL AUTO MSG */}
      <div id="modal-automsg" className={msgAuto ? "show" : ""}>
        {msgAuto && (
          <div className="edit-box">
            <h3>📲 Primeira Tentativa de Contato</h3>
            <div style={{ background: '#f8fafc', padding: '15px', borderRadius: '8px', fontSize: '0.9rem', marginBottom: '15px', border: '1px solid #e2e8f0' }}>
              <p><strong>Primeira tentativa de contato</strong></p>
              <p>Nome do cliente: {msgAuto.cli}</p>
              <p>Celular: {msgAuto.cel}</p>
              <p>Hora: {now.toLocaleTimeString()}</p>
              <p>Analista: {msgAuto.analista || "Bruno Almeida"}</p>
            </div>
            <p style={{ fontSize: '0.8rem', color: 'var(--gray)', marginBottom: '15px' }}>* A mensagem será copiada e inserida como comentário no Pipefy.</p>
            <div className="edit-actions">
              <button className="btn-cancel" onClick={() => setMsgAuto(null)}>Fechar</button>
              <button className="btn-save" onClick={async () => {
                const text = `Primeira tentativa de contato\n\nNome do cliente: ${msgAuto.cli}\nCelular: ${msgAuto.cel}\nHora: ${now.toLocaleTimeString()}\nAnalista: ${msgAuto.analista || "Bruno Almeida"}`;
                navigator.clipboard.writeText(text);
                toast("📋 Copiado!");
                
                // Real Sync to Pipefy
                if (msgAuto.id) {
                  await syncComment(msgAuto.id, text);
                }
                
                setMsgAuto(null);
              }}>Copiar e Sincronizar</button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
