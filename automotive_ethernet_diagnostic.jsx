import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  ReferenceLine,
  ReferenceArea,
  ResponsiveContainer,
  Tooltip,
  AreaChart,
  Area,
} from "recharts";
import {
  Activity,
  Cable,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Zap,
  Radio,
  Cpu,
  Pause,
  Play,
  RotateCw,
  ChevronRight,
  Waves,
} from "lucide-react";

/* ────────────────────────────────────────────────────────────────────────
   AUTOMOTIVE ETHERNET DIAGNOSTIC TOOL
   100BASE-T1 / 1000BASE-T1 single-pair Ethernet analyzer
   ──────────────────────────────────────────────────────────────────────── */

const SCENARIOS = {
  healthy: {
    label: "Nominal link",
    code: "OK",
    snr: 23.4,
    mse: -23.1,
    cableLen: 8.2,
    faultDist: null,
    faultType: null,
    crcRate: 0.0,
    eyeOpening: 0.92,
    impedanceVar: 0.5,
    severity: 0,
  },
  open: {
    label: "Open circuit @ 4.7 m",
    code: "FAULT",
    snr: 4.2,
    mse: -5.1,
    cableLen: 8.2,
    faultDist: 4.7,
    faultType: "open",
    crcRate: 412,
    eyeOpening: 0.05,
    impedanceVar: 9.8,
    severity: 3,
  },
  short: {
    label: "Pair shorted @ 2.1 m",
    code: "FAULT",
    snr: 1.8,
    mse: -2.4,
    cableLen: 8.2,
    faultDist: 2.1,
    faultType: "short",
    crcRate: 980,
    eyeOpening: 0.0,
    impedanceVar: 12.4,
    severity: 4,
  },
  impedance: {
    label: "Connector impedance mismatch",
    code: "WARN",
    snr: 14.6,
    mse: -14.2,
    cableLen: 8.2,
    faultDist: 6.4,
    faultType: "mismatch",
    crcRate: 18,
    eyeOpening: 0.41,
    impedanceVar: 4.3,
    severity: 2,
  },
  emc: {
    label: "EMC ingress / aggressor coupling",
    code: "WARN",
    snr: 11.9,
    mse: -11.7,
    cableLen: 8.2,
    faultDist: null,
    faultType: "emc",
    crcRate: 64,
    eyeOpening: 0.28,
    impedanceVar: 1.2,
    severity: 2,
  },
  msmismatch: {
    label: "Master/Slave config conflict",
    code: "FAULT",
    snr: 0,
    mse: 0,
    cableLen: 8.2,
    faultDist: null,
    faultType: "config",
    crcRate: 0,
    eyeOpening: 0,
    impedanceVar: 0.3,
    severity: 4,
  },
};

const PROTOCOLS = [
  { name: "SOME/IP", share: 38, color: "#ff9d00" },
  { name: "AVB/TSN", share: 24, color: "#00e1ff" },
  { name: "DoIP",    share: 14, color: "#c084fc" },
  { name: "UDP-NM",  share: 11, color: "#22d3ee" },
  { name: "ARP/ICMP", share: 7, color: "#94a3b8" },
  { name: "Other",   share: 6,  color: "#475569" },
];

/* ────────── Eye Diagram synthesizer (PAM3 simulation) ────────── */
function buildEyeTrace(opening, seed = 1) {
  // PAM3: three symbol levels at -1, 0, +1.
  // Overlay many cycles to form the eye.
  const traces = [];
  const points = 120;
  const cycles = 14;
  const noise = (1 - opening) * 0.55;
  let s = seed;
  const rand = () => {
    s = (s * 9301 + 49297) % 233280;
    return s / 233280;
  };

  for (let c = 0; c < cycles; c++) {
    const trace = [];
    const startLevel = Math.floor(rand() * 3) - 1; // -1, 0, +1
    const endLevel = Math.floor(rand() * 3) - 1;
    for (let i = 0; i < points; i++) {
      const t = i / (points - 1);
      // Raised-cosine-ish transition
      const w = 0.5 - 0.5 * Math.cos(Math.PI * t);
      const ideal = startLevel * (1 - w) + endLevel * w;
      const jitter = (rand() - 0.5) * noise;
      const y = ideal + jitter;
      trace.push({ x: t * 2 - 1, y });
    }
    traces.push(trace);
  }
  return traces;
}

/* ────────── TDR (Time-Domain Reflectometry) synthesizer ────────── */
function buildTDR(cableLen, faultDist, faultType, impedanceVar) {
  // 100 Ω nominal characteristic impedance for automotive Ethernet
  const Z0 = 100;
  const data = [];
  const steps = 80;
  const maxDist = Math.max(cableLen + 4, 12);
  for (let i = 0; i < steps; i++) {
    const d = (i / (steps - 1)) * maxDist;
    let z = Z0;

    // Subtle natural variation
    z += Math.sin(d * 1.7) * impedanceVar * 0.4;

    // End of cable reflection
    if (d > cableLen) {
      z = Z0 + (d - cableLen) * 3;
    }

    // Fault signature
    if (faultDist && Math.abs(d - faultDist) < 0.6) {
      const k = 1 - Math.abs(d - faultDist) / 0.6;
      if (faultType === "open") z += 80 * k;
      else if (faultType === "short") z -= 70 * k;
      else if (faultType === "mismatch") z += 25 * k;
    }

    data.push({ d: +d.toFixed(2), z: +z.toFixed(1) });
  }
  return data;
}

/* ────────── Findings engine ────────── */
function deriveFindings(s) {
  const out = [];
  if (s.code === "OK") {
    out.push({
      level: "ok",
      title: "Link operating within spec",
      detail: `SNR margin ${(s.snr - 17.5).toFixed(1)} dB above OPEN Alliance TC8 limit. No action required.`,
    });
    out.push({
      level: "info",
      title: "Cable length nominal",
      detail: `Measured electrical length ${s.cableLen.toFixed(1)} m, within 15 m segment limit.`,
    });
    return out;
  }

  if (s.faultType === "open") {
    out.push({
      level: "error",
      title: `Open circuit detected at ${s.faultDist} m`,
      detail: "TDR shows positive reflection coefficient near +1.0. Likely broken conductor, unseated connector pin, or crimp failure. Inspect inline connector closest to that distance.",
    });
  }
  if (s.faultType === "short") {
    out.push({
      level: "error",
      title: `Conductor short at ${s.faultDist} m`,
      detail: "TDR shows negative reflection near −1.0. Pair conductors are touching or one side is shorted to chassis. Disconnect and verify with DMM resistance check (<5 Ω = short).",
    });
  }
  if (s.faultType === "mismatch") {
    out.push({
      level: "warn",
      title: `Impedance discontinuity at ${s.faultDist} m`,
      detail: "Characteristic impedance deviates ~25 Ω from nominal 100 Ω. Suggests loose connector, stub branch, or unrated inline splice. Reseat connector and verify torque.",
    });
  }
  if (s.faultType === "emc") {
    out.push({
      level: "warn",
      title: "Elevated noise floor — EMC ingress suspected",
      detail: "SNR degraded with no TDR anomaly. Check pair twist integrity, shield bonding to ground, and routing distance from ignition coils / HV bus / inverter cables.",
    });
  }
  if (s.faultType === "config") {
    out.push({
      level: "error",
      title: "PHY autoneg disabled — master/slave conflict",
      detail: "Both ends configured as SLAVE (or both as MASTER). 100BASE-T1 has no autonegotiation; one end must be strapped MASTER, the other SLAVE. Verify ECU strapping / register 0x09 bit 14.",
    });
  }
  if (s.snr > 0 && s.snr < 17.5 && s.faultType !== "config") {
    out.push({
      level: "warn",
      title: `SNR below OPEN Alliance TC8 limit (${s.snr.toFixed(1)} dB)`,
      detail: "Link will work but bit-error rate will rise under thermal stress or vibration. Resolve before vehicle release.",
    });
  }
  if (s.crcRate > 100) {
    out.push({
      level: "error",
      title: `CRC error rate ${s.crcRate}/s exceeds threshold`,
      detail: "Frame integrity compromised. Expect MAC-layer retransmits and SOME/IP timeouts in dependent ECUs.",
    });
  }
  return out;
}

/* ────────── Main component ────────── */
export default function AutomotiveEthernetDiagnostic() {
  const [scenarioKey, setScenarioKey] = useState("healthy");
  const [running, setRunning] = useState(true);
  const [tick, setTick] = useState(0);
  const [crcCount, setCrcCount] = useState(0);
  const [frameCount, setFrameCount] = useState(0);
  const lastTickRef = useRef(Date.now());

  const scenario = SCENARIOS[scenarioKey];

  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => {
      const now = Date.now();
      const dt = (now - lastTickRef.current) / 1000;
      lastTickRef.current = now;
      setTick((t) => t + 1);
      setCrcCount((c) => c + Math.round(scenario.crcRate * dt));
      setFrameCount((f) => f + Math.round(12500 * dt)); // ~100 Mbps avg frames
    }, 400);
    return () => clearInterval(id);
  }, [running, scenarioKey, scenario.crcRate]);

  // Reset counters when scenario changes
  useEffect(() => {
    setCrcCount(0);
    setFrameCount(0);
    lastTickRef.current = Date.now();
  }, [scenarioKey]);

  const eyeTraces = useMemo(
    () => buildEyeTrace(scenario.eyeOpening, tick + 1),
    [scenario.eyeOpening, tick]
  );
  const tdrData = useMemo(
    () => buildTDR(scenario.cableLen, scenario.faultDist, scenario.faultType, scenario.impedanceVar),
    [scenario]
  );
  const findings = useMemo(() => deriveFindings(scenario), [scenario]);

  const statusColor =
    scenario.code === "OK" ? "#22d97a" : scenario.code === "WARN" ? "#ffb020" : "#ff4d4f";

  return (
    <div
      style={{
        fontFamily:
          "'IBM Plex Mono', ui-monospace, 'Cascadia Code', 'Source Code Pro', Menlo, monospace",
      }}
      className="min-h-screen bg-[#070a0c] text-slate-200 p-4 md:p-6"
    >
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@300;400;500;600&family=Syne:wght@600;800&display=swap');
        .display-font { font-family: 'Syne', sans-serif; letter-spacing: -0.02em; }
        .scanline::before {
          content: ""; position: absolute; inset: 0; pointer-events: none;
          background: repeating-linear-gradient(0deg, rgba(255,255,255,0.012) 0 1px, transparent 1px 3px);
        }
        .blink { animation: blink 1.4s ease-in-out infinite; }
        @keyframes blink { 0%,100%{opacity:1} 50%{opacity:0.35} }
        .panel { background: linear-gradient(180deg,#0d1316 0%,#0a0f12 100%); border:1px solid #1d262c; }
        .grid-bg {
          background-image:
            linear-gradient(rgba(255,149,0,0.06) 1px, transparent 1px),
            linear-gradient(90deg, rgba(255,149,0,0.06) 1px, transparent 1px);
          background-size: 24px 24px;
        }
      `}</style>

      {/* ─── Header ─── */}
      <header className="flex flex-wrap items-end justify-between gap-4 mb-6 border-b border-[#1d262c] pb-4">
        <div>
          <div className="text-xs tracking-[0.3em] text-amber-500/70 mb-1">
            OPEN ALLIANCE · TC8 · IEEE 802.3bw / 802.3bp
          </div>
          <h1 className="display-font text-3xl md:text-4xl font-extrabold text-slate-100">
            AUTO-ETH <span className="text-amber-500">DIAG</span> /// v2.6
          </h1>
          <div className="text-[11px] text-slate-500 mt-1">
            Single-pair Ethernet bus analyzer — 100BASE-T1 / 1000BASE-T1
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="text-right">
            <div className="text-[10px] tracking-widest text-slate-500">LINK STATUS</div>
            <div className="flex items-center gap-2 justify-end mt-1">
              <span
                className={`w-2.5 h-2.5 rounded-full ${running ? "blink" : ""}`}
                style={{ background: statusColor, boxShadow: `0 0 12px ${statusColor}` }}
              />
              <span className="display-font text-xl font-bold" style={{ color: statusColor }}>
                {scenario.code}
              </span>
            </div>
          </div>
          <button
            onClick={() => setRunning((r) => !r)}
            className="px-3 py-2 border border-amber-500/50 text-amber-400 hover:bg-amber-500/10 text-xs tracking-widest flex items-center gap-2"
          >
            {running ? <Pause size={14} /> : <Play size={14} />}
            {running ? "PAUSE" : "RUN"}
          </button>
        </div>
      </header>

      {/* ─── Scenario selector ─── */}
      <div className="mb-6">
        <div className="text-[10px] tracking-[0.3em] text-slate-500 mb-2">
          ⟶ FAULT INJECTION / TEST MODE
        </div>
        <div className="flex flex-wrap gap-2">
          {Object.entries(SCENARIOS).map(([key, s]) => (
            <button
              key={key}
              onClick={() => setScenarioKey(key)}
              className={`px-3 py-1.5 text-[11px] tracking-wider border transition-all ${
                scenarioKey === key
                  ? "border-amber-500 bg-amber-500/10 text-amber-300"
                  : "border-[#1d262c] text-slate-400 hover:border-slate-600 hover:text-slate-200"
              }`}
            >
              {scenarioKey === key && <ChevronRight size={12} className="inline mr-1" />}
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {/* ─── Top metrics row ─── */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">
        <MetricCard
          icon={<Cpu size={14} />}
          label="PHY MODE"
          value={scenario.code === "FAULT" && scenario.faultType === "config" ? "NO-LINK" : "MASTER"}
          sub={scenario.code === "FAULT" && scenario.faultType === "config" ? "config error" : "100BASE-T1 · full-duplex"}
          tone={scenario.code === "FAULT" && scenario.faultType === "config" ? "error" : "ok"}
        />
        <MetricCard
          icon={<Activity size={14} />}
          label="SNR"
          value={`${scenario.snr.toFixed(1)} dB`}
          sub={`MSE ${scenario.mse.toFixed(1)} dB · limit 17.5 dB`}
          tone={scenario.snr >= 17.5 ? "ok" : scenario.snr >= 10 ? "warn" : "error"}
        />
        <MetricCard
          icon={<Cable size={14} />}
          label="CABLE LENGTH"
          value={`${scenario.cableLen.toFixed(1)} m`}
          sub={scenario.faultDist ? `fault @ ${scenario.faultDist} m` : "no discontinuity"}
          tone={scenario.faultDist ? "error" : "ok"}
        />
        <MetricCard
          icon={<Zap size={14} />}
          label="CRC ERR / FRAMES"
          value={`${crcCount.toLocaleString()}`}
          sub={`${frameCount.toLocaleString()} frames · ${scenario.crcRate}/s`}
          tone={scenario.crcRate > 100 ? "error" : scenario.crcRate > 0 ? "warn" : "ok"}
        />
      </div>

      {/* ─── Main visualizations ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-6">
        {/* Eye diagram */}
        <div className="panel p-4 relative overflow-hidden scanline">
          <PanelHeader
            icon={<Waves size={14} />}
            title="EYE DIAGRAM"
            sub="PAM-3 · symbol rate 66.67 MBd · persistence overlay"
          />
          <div className="h-64 mt-3 relative grid-bg">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart margin={{ top: 10, right: 10, left: 0, bottom: 10 }}>
                <XAxis
                  type="number"
                  dataKey="x"
                  domain={[-1, 1]}
                  stroke="#334155"
                  tick={{ fill: "#475569", fontSize: 9 }}
                  tickFormatter={(v) => `${v.toFixed(1)}T`}
                />
                <YAxis
                  type="number"
                  domain={[-1.6, 1.6]}
                  stroke="#334155"
                  tick={{ fill: "#475569", fontSize: 9 }}
                  tickFormatter={(v) => `${v.toFixed(1)}`}
                />
                <ReferenceLine y={1} stroke="#1d262c" strokeDasharray="2 2" />
                <ReferenceLine y={0} stroke="#1d262c" strokeDasharray="2 2" />
                <ReferenceLine y={-1} stroke="#1d262c" strokeDasharray="2 2" />
                {eyeTraces.map((trace, i) => (
                  <Line
                    key={i}
                    data={trace}
                    type="monotone"
                    dataKey="y"
                    stroke="#ff9d00"
                    strokeWidth={1}
                    strokeOpacity={0.35}
                    dot={false}
                    isAnimationActive={false}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
            <div className="absolute top-2 right-3 text-[10px] text-amber-500/70 tracking-widest">
              EYE OPENING {(scenario.eyeOpening * 100).toFixed(0)}%
            </div>
          </div>
        </div>

        {/* TDR */}
        <div className="panel p-4 relative overflow-hidden scanline">
          <PanelHeader
            icon={<Radio size={14} />}
            title="TIME-DOMAIN REFLECTOMETRY"
            sub="characteristic impedance Z₀ = 100 Ω · single-pair"
          />
          <div className="h-64 mt-3 grid-bg">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={tdrData} margin={{ top: 10, right: 10, left: 0, bottom: 10 }}>
                <defs>
                  <linearGradient id="tdrGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#00e1ff" stopOpacity={0.5} />
                    <stop offset="100%" stopColor="#00e1ff" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <XAxis
                  dataKey="d"
                  stroke="#334155"
                  tick={{ fill: "#475569", fontSize: 9 }}
                  tickFormatter={(v) => `${v}m`}
                />
                <YAxis
                  domain={[0, 200]}
                  stroke="#334155"
                  tick={{ fill: "#475569", fontSize: 9 }}
                  tickFormatter={(v) => `${v}Ω`}
                />
                <Tooltip
                  contentStyle={{
                    background: "#0a0f12",
                    border: "1px solid #1d262c",
                    fontSize: 11,
                  }}
                  labelFormatter={(d) => `Distance ${d} m`}
                  formatter={(v) => [`${v} Ω`, "Z"]}
                />
                <ReferenceLine y={100} stroke="#22d97a" strokeDasharray="3 3" strokeOpacity={0.5} />
                {scenario.faultDist && (
                  <ReferenceArea
                    x1={scenario.faultDist - 0.4}
                    x2={scenario.faultDist + 0.4}
                    fill="#ff4d4f"
                    fillOpacity={0.15}
                  />
                )}
                <Area
                  type="monotone"
                  dataKey="z"
                  stroke="#00e1ff"
                  strokeWidth={2}
                  fill="url(#tdrGrad)"
                  isAnimationActive={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* ─── Bottom row: Protocols + Findings ─── */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Protocol breakdown */}
        <div className="panel p-4">
          <PanelHeader
            icon={<Activity size={14} />}
            title="PROTOCOL TRAFFIC"
            sub="L4-L7 distribution · last 60 s"
          />
          <div className="mt-3 space-y-2.5">
            {PROTOCOLS.map((p) => (
              <div key={p.name}>
                <div className="flex justify-between text-[11px] mb-1">
                  <span className="text-slate-300">{p.name}</span>
                  <span className="text-slate-500 tabular-nums">{p.share}%</span>
                </div>
                <div className="h-1.5 bg-[#11181c] overflow-hidden">
                  <div
                    className="h-full transition-all duration-700"
                    style={{ width: `${p.share}%`, background: p.color }}
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Findings — spans 2 cols */}
        <div className="panel p-4 lg:col-span-2">
          <PanelHeader
            icon={<AlertTriangle size={14} />}
            title="DIAGNOSTIC FINDINGS"
            sub={`${findings.length} finding${findings.length === 1 ? "" : "s"} · auto-generated`}
          />
          <div className="mt-3 space-y-2.5 max-h-[280px] overflow-y-auto pr-1">
            {findings.map((f, i) => (
              <Finding key={i} {...f} />
            ))}
          </div>
        </div>
      </div>

      <footer className="mt-8 pt-4 border-t border-[#1d262c] flex flex-wrap justify-between text-[10px] tracking-widest text-slate-600">
        <span>OPEN ALLIANCE TC8 · ISO 21111 · IEEE 802.3</span>
        <span className="flex items-center gap-2">
          <RotateCw size={10} className={running ? "animate-spin" : ""} />
          SCAN CYCLE #{tick.toString().padStart(5, "0")}
        </span>
      </footer>
    </div>
  );
}

/* ────────── Sub-components ────────── */
function MetricCard({ icon, label, value, sub, tone = "ok" }) {
  const colors = {
    ok: { bar: "#22d97a", text: "#22d97a" },
    warn: { bar: "#ffb020", text: "#ffb020" },
    error: { bar: "#ff4d4f", text: "#ff4d4f" },
  };
  const c = colors[tone];
  return (
    <div className="panel p-3 relative overflow-hidden">
      <div
        className="absolute left-0 top-0 bottom-0 w-[2px]"
        style={{ background: c.bar, boxShadow: `0 0 8px ${c.bar}` }}
      />
      <div className="flex items-center gap-1.5 text-[10px] tracking-[0.25em] text-slate-500 mb-2">
        {icon}
        {label}
      </div>
      <div className="display-font text-2xl font-bold tabular-nums" style={{ color: c.text }}>
        {value}
      </div>
      <div className="text-[10px] text-slate-500 mt-1">{sub}</div>
    </div>
  );
}

function PanelHeader({ icon, title, sub }) {
  return (
    <div className="flex items-end justify-between border-b border-[#1d262c] pb-2">
      <div>
        <div className="flex items-center gap-2 text-[11px] tracking-[0.25em] text-amber-500/80">
          {icon}
          {title}
        </div>
        <div className="text-[10px] text-slate-500 mt-1">{sub}</div>
      </div>
    </div>
  );
}

function Finding({ level, title, detail }) {
  const map = {
    ok: { Icon: CheckCircle2, color: "#22d97a", tag: "OK" },
    info: { Icon: Activity, color: "#64748b", tag: "INFO" },
    warn: { Icon: AlertTriangle, color: "#ffb020", tag: "WARN" },
    error: { Icon: XCircle, color: "#ff4d4f", tag: "FAULT" },
  };
  const { Icon, color, tag } = map[level];
  return (
    <div
      className="border-l-2 pl-3 py-2 bg-black/20"
      style={{ borderColor: color }}
    >
      <div className="flex items-center gap-2 text-[10px] tracking-widest mb-1" style={{ color }}>
        <Icon size={12} />
        <span>{tag}</span>
        <span className="text-slate-600">·</span>
        <span className="text-slate-300 normal-case">{title}</span>
      </div>
      <div className="text-[11px] text-slate-400 leading-relaxed">{detail}</div>
    </div>
  );
}
