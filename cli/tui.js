// Zero-dependency ANSI/UTF-8 terminal UI component library for Parcel.

export const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  italic: '\x1b[3m',
  underline: '\x1b[4m',
  inverse: '\x1b[7m',

  // Parcel warm editorial palette (24-bit truecolor)
  orange: '\x1b[38;2;217;87;43m',
  orangeSoft: '\x1b[38;2;241;154;118m',
  orangeBg: '\x1b[48;2;54;31;23m',
  orangeBgStrong: '\x1b[48;2;86;41;24m',
  cream: '\x1b[38;2;247;243;234m',
  ink: '\x1b[38;2;30;28;25m',
  inkBg: '\x1b[48;2;26;24;21m',
  surfaceBg: '\x1b[48;2;36;33;29m',
  panelBg: '\x1b[48;2;46;42;37m',
  muted: '\x1b[38;2;152;143;131m',
  subtle: '\x1b[38;2;104;97;88m',
  green: '\x1b[38;2;72;168;124m',
  greenBg: '\x1b[48;2;24;54;40m',
  amber: '\x1b[38;2;232;168;74m',
  amberBg: '\x1b[48;2;64;46;20m',
  red: '\x1b[38;2;226;102;86m',
  redBg: '\x1b[48;2;64;26;24m',
  blue: '\x1b[38;2;112;165;226m',

  altEnter: '\x1b[?1049h',
  altLeave: '\x1b[?1049l',
  cursorHide: '\x1b[?25l',
  cursorShow: '\x1b[?25h',
  screenClear: '\x1b[2J\x1b[H',
  cursorHome: '\x1b[H',
  clearToEnd: '\x1b[J',
};

const ANSI_RE = /\x1b\[[0-9;]*m/g;

export const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const SPARK_CHARS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

export function renderButton(label, { tone = 'default', bold = true } = {}) {
  const styles = {
    default: [ANSI.cream, ANSI.panelBg],
    accent: [ANSI.cream, ANSI.orangeBgStrong],
    green: [ANSI.green, ANSI.greenBg],
    red: [ANSI.red, ANSI.redBg],
    amber: [ANSI.amber, ANSI.amberBg],
  };
  const [fg, bg] = styles[tone] || styles.default;
  const weight = bold ? ANSI.bold : '';
  return `${bg}${weight}${fg} ${label} ${ANSI.reset}`;
}

export function stripAnsi(text) {
  return String(text ?? '').replace(ANSI_RE, '');
}

export function visibleLength(text) {
  return stripAnsi(text).length;
}

export function truncateText(text, max) {
  const value = String(text ?? '');
  if (max <= 0) return '';
  if (value.length <= max) return value;
  if (max === 1) return '…';
  return `${value.slice(0, max - 1)}…`;
}

export function truncateAnsi(text, max) {
  if (max <= 0) return '';
  const plain = stripAnsi(text);
  if (plain.length <= max) return text;
  // Walk preserving ANSI SGR sequences until visible limit is hit.
  let out = '';
  let vis = 0;
  let i = 0;
  const target = Math.max(0, max - 1);
  while (i < text.length && vis < target) {
    if (text[i] === '\x1b') {
      const match = text.slice(i).match(/^\x1b\[[0-9;]*m/);
      if (match) {
        out += match[0];
        i += match[0].length;
        continue;
      }
    }
    out += text[i];
    vis += 1;
    i += 1;
  }
  return `${out}…${ANSI.reset}`;
}

export function padRightVisible(text, width) {
  const len = visibleLength(text);
  if (len >= width) return truncateAnsi(text, width);
  return `${text}${' '.repeat(width - len)}`;
}

export function padCenterVisible(text, width) {
  const len = visibleLength(text);
  if (len >= width) return truncateAnsi(text, width);
  const total = width - len;
  const left = Math.floor(total / 2);
  const right = total - left;
  return `${' '.repeat(left)}${text}${' '.repeat(right)}`;
}

export function wrapText(text, maxWidth) {
  const width = Math.max(8, maxWidth);
  const paragraphs = String(text ?? '').split('\n');
  const lines = [];
  for (const para of paragraphs) {
    if (!para.trim()) {
      lines.push('');
      continue;
    }
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      if (!current) {
        current = word.length > width ? truncateText(word, width) : word;
      } else if (current.length + 1 + word.length <= width) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        current = word.length > width ? truncateText(word, width) : word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

/* -------------------------------------------------------------------------- */
/* Components: Spinner / Loader                                               */
/* -------------------------------------------------------------------------- */

export function renderSpinner(frameIndex = 0, label = 'Loading…', color = ANSI.orange) {
  const frame = SPINNER_FRAMES[Math.abs(Math.floor(frameIndex)) % SPINNER_FRAMES.length];
  return `${color}${frame}${ANSI.reset} ${ANSI.cream}${label}${ANSI.reset}`;
}

/* -------------------------------------------------------------------------- */
/* Components: Progress Bar & Sparkline                                       */
/* -------------------------------------------------------------------------- */

export function renderProgressBar({
  ratio = 0,
  width = 24,
  fillColor = ANSI.orange,
  trackColor = ANSI.subtle,
  showPercent = true,
  label = '',
} = {}) {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const barWidth = Math.max(6, width);
  const filled = Math.round(clamped * barWidth);
  const empty = Math.max(0, barWidth - filled);
  const bar = `${fillColor}${'█'.repeat(filled)}${trackColor}${'░'.repeat(empty)}${ANSI.reset}`;
  const pct = showPercent ? ` ${ANSI.bold}${ANSI.cream}${String(Math.round(clamped * 100)).padStart(3)}%${ANSI.reset}` : '';
  const prefix = label ? `${ANSI.muted}${label}${ANSI.reset} ` : '';
  return `${prefix}${bar}${pct}`;
}

export function renderSparkline(values = [], { width = 24, color = ANSI.orangeSoft } = {}) {
  const slice = values.slice(-width);
  const padded =
    slice.length < width
      ? [...new Array(width - slice.length).fill(0), ...slice]
      : slice;
  const max = Math.max(1, ...padded.map((v) => Number(v) || 0));
  const chars = padded
    .map((v) => {
      const n = Math.max(0, Number(v) || 0);
      const idx = n === 0 ? 0 : Math.min(SPARK_CHARS.length - 1, Math.max(1, Math.round((n / max) * (SPARK_CHARS.length - 1))));
      return n === 0 ? `${ANSI.subtle}${SPARK_CHARS[0]}${ANSI.reset}` : `${color}${SPARK_CHARS[idx]}${ANSI.reset}`;
    })
    .join('');
  return chars;
}

/* -------------------------------------------------------------------------- */
/* Components: Box / Panel / Side-by-Side Layout                              */
/* -------------------------------------------------------------------------- */

export function drawBox(lines, {
  width = 40,
  title = '',
  badge = '',
  borderColor = ANSI.subtle,
  titleColor = ANSI.orange,
  paddingX = 1,
  bg = '',
} = {}) {
  const boxWidth = Math.max(16, Math.floor(width));
  const inner = Math.max(1, boxWidth - 2);
  const contentWidth = Math.max(1, inner - paddingX * 2);
  const pad = ' '.repeat(paddingX);

  let top;
  if (title || badge) {
    const plainTitle = title ? ` ${title} ` : '';
    const plainBadge = badge ? ` ${badge} ` : '';
    const lead = title ? '╭─' : '╭';
    const leadLen = title ? 2 : 1;
    const rem = Math.max(0, boxWidth - 1 - leadLen - visibleLength(plainTitle) - visibleLength(plainBadge));
    top =
      `${borderColor}${lead}${ANSI.reset}` +
      (title ? `${ANSI.bold}${titleColor}${plainTitle}${ANSI.reset}` : '') +
      `${borderColor}${'─'.repeat(rem)}${ANSI.reset}` +
      plainBadge +
      `${borderColor}╮${ANSI.reset}`;
    if (visibleLength(top) > boxWidth) {
      top = `${borderColor}╭${'─'.repeat(inner)}╮${ANSI.reset}`;
    }
  } else {
    top = `${borderColor}╭${'─'.repeat(inner)}╮${ANSI.reset}`;
  }

  const out = [top];
  for (const rawLine of lines) {
    const fitted = padRightVisible(rawLine, contentWidth);
    out.push(`${borderColor}│${ANSI.reset}${bg}${pad}${fitted}${pad}${ANSI.reset}${borderColor}│${ANSI.reset}`);
  }
  out.push(`${borderColor}╰${'─'.repeat(inner)}╯${ANSI.reset}`);
  return out;
}

export function drawDivider(width, color = ANSI.subtle) {
  return `${color}${'─'.repeat(Math.max(1, width))}${ANSI.reset}`;
}

export function joinColumns(leftLines, rightLines, { leftWidth, rightWidth, gap = 2 } = {}) {
  const height = Math.max(leftLines.length, rightLines.length);
  const spacer = ' '.repeat(gap);
  const out = [];
  for (let i = 0; i < height; i += 1) {
    const l = padRightVisible(leftLines[i] ?? '', leftWidth);
    const r = padRightVisible(rightLines[i] ?? '', rightWidth);
    out.push(`${l}${spacer}${r}`);
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Components: Tabs Bar                                                       */
/* -------------------------------------------------------------------------- */

export function renderTabsWithZones(tabs = [], activeIndex = 0, width = 80) {
  const compact = width < 76;
  const zones = [];
  const segs = [];
  const underlines = [];
  let col = 1; // 1-indexed

  tabs.forEach((tab, idx) => {
    const active = idx === activeIndex;
    const badgeText = !compact && tab.badge ? ` ${tab.badge}` : '';
    const plainSeg = ` ${idx + 1} ${tab.label}${badgeText} `;
    const segLen = plainSeg.length;

    const badge = !compact && tab.badge ? ` ${active ? ANSI.orangeSoft : ANSI.muted}${tab.badge}${ANSI.reset}` : '';
    const keyHint = `${active ? ANSI.orange : ANSI.subtle}${idx + 1}${ANSI.reset}`;
    const label = active
      ? `${ANSI.bold}${ANSI.cream}${tab.label}${ANSI.reset}`
      : `${ANSI.muted}${tab.label}${ANSI.reset}`;
    const inner = `${keyHint} ${label}${badge}`;
    const styled = active
      ? `${ANSI.orangeBgStrong} ${inner} ${ANSI.reset}`
      : ` ${inner} `;

    segs.push(styled);
    underlines.push(
      idx === activeIndex
        ? `${ANSI.orange}${'━'.repeat(segLen)}${ANSI.reset}`
        : `${ANSI.subtle}${'─'.repeat(segLen)}${ANSI.reset}`
    );
    zones.push({ index: idx, x1: col, x2: col + segLen - 1 });
    col += segLen + 1; // account for separator
  });

  return {
    line: padRightVisible(segs.join(`${ANSI.subtle}│${ANSI.reset}`), width),
    underline: padRightVisible(underlines.join(`${ANSI.subtle}─${ANSI.reset}`), width),
    zones,
  };
}

export function renderTabs(tabs = [], activeIndex = 0, width = 80) {
  const { line, underline } = renderTabsWithZones(tabs, activeIndex, width);
  return [line, underline];
}

/* -------------------------------------------------------------------------- */
/* Components: Collapsible Dropdown Select                                    */
/* -------------------------------------------------------------------------- */

export function renderDropdownControl({
  label = 'Select',
  options = [],
  selectedIndex = 0,
  focused = false,
  open = false,
  width = 26,
} = {}) {
  const current = options[selectedIndex] || options[0] || { label: '—' };
  const arrow = open ? '▴' : '▾';
  const border = open ? ANSI.orange : focused ? ANSI.orangeSoft : ANSI.subtle;
  const bg = open || focused ? ANSI.orangeBg : ANSI.surfaceBg;
  const labelPrefix = label ? `${ANSI.muted}${label}: ${ANSI.reset}` : '';
  const text = `${labelPrefix}${ANSI.bold}${ANSI.cream}${current.label}${ANSI.reset}`;
  const inner = Math.max(8, width - 4);
  const spaced = `${padRightVisible(text, inner - 2)} ${focused || open ? ANSI.orange : ANSI.muted}${arrow}${ANSI.reset}`;
  return `${border}[${ANSI.reset}${bg} ${spaced} ${ANSI.reset}${border}]${ANSI.reset}`;
}

export function renderDropdownMenu({
  title = '',
  options = [],
  selectedIndex = 0,
  cursorIndex = 0,
  width = 28,
} = {}) {
  const inner = Math.max(8, width - 4);
  const rows = options.map((opt, idx) => {
    const active = idx === cursorIndex;
    const chosen = idx === selectedIndex;
    const mark = chosen ? `${ANSI.green}✓${ANSI.reset}` : ' ';
    const pointer = active ? `${ANSI.orange}❯${ANSI.reset}` : ' ';
    const label = active
      ? `${ANSI.bold}${ANSI.cream}${truncateText(opt.label, inner - 4)}${ANSI.reset}`
      : `${opt.danger ? ANSI.red : ANSI.cream}${truncateText(opt.label, inner - 4)}${ANSI.reset}`;
    const line = `${pointer} ${label}`;
    const withCheck = `${padRightVisible(line, inner - 2)} ${mark}`;
    return active ? `${ANSI.orangeBgStrong}${withCheck}${ANSI.reset}` : withCheck;
  });
  return drawBox(rows, {
    width,
    title,
    borderColor: ANSI.orange,
    titleColor: ANSI.orangeSoft,
    paddingX: 1,
    bg: ANSI.surfaceBg,
  });
}

/* -------------------------------------------------------------------------- */
/* Components: Scrollable Data Table                                          */
/* -------------------------------------------------------------------------- */

export function renderTable({
  columns = [],
  rows = [],
  selectedIndex = 0,
  maxRows = 8,
  width = 76,
  emptyTitle = 'Nothing here yet.',
  emptyHint = '',
  focused = true,
} = {}) {
  const totalFixed = columns.reduce((sum, c) => sum + (c.width || 0), 0);
  const flexCols = columns.filter((c) => !c.width);
  const gaps = Math.max(0, columns.length - 1) * 2;
  const pointerWidth = 2;
  const remaining = Math.max(10, width - pointerWidth - totalFixed - gaps);
  const flexWidth = flexCols.length > 0 ? Math.floor(remaining / flexCols.length) : 0;

  const firstFlexIdx = columns.findIndex((c) => !c.width);
  const resolvedCols = columns.map((col, idx) => {
    const w =
      col.width ||
      flexWidth + (idx === firstFlexIdx && flexCols.length > 0 ? remaining - flexWidth * flexCols.length : 0);
    return { ...col, resolvedWidth: Math.max(4, w) };
  });

  const headerText =
    '  ' +
    resolvedCols
      .map((col) => `${ANSI.dim}${ANSI.muted}${padRightVisible(col.label, col.resolvedWidth)}${ANSI.reset}`)
      .join('  ');

  const out = [padRightVisible(headerText, width), drawDivider(width, ANSI.subtle)];

  if (rows.length === 0) {
    out.push('');
    out.push(padCenterVisible(`${ANSI.muted}${emptyTitle}${ANSI.reset}`, width));
    if (emptyHint) {
      out.push(padCenterVisible(`${ANSI.subtle}${emptyHint}${ANSI.reset}`, width));
    }
    while (out.length < maxRows + 2) out.push('');
    return out;
  }

  const clamped = Math.max(0, Math.min(selectedIndex, rows.length - 1));
  const viewport = Math.max(1, maxRows);
  let start = 0;
  if (clamped >= viewport) start = clamped - viewport + 1;
  const slice = rows.slice(start, start + viewport);

  slice.forEach((row, relIdx) => {
    const idx = start + relIdx;
    const active = focused && idx === clamped;
    const pointer = active ? `${ANSI.orange}❯${ANSI.reset} ` : '  ';
    const cells = resolvedCols
      .map((col) => {
        const raw = typeof col.render === 'function' ? col.render(row, active) : row[col.key] ?? '';
        const text = String(raw);
        return col.align === 'right'
          ? `${' '.repeat(Math.max(0, col.resolvedWidth - visibleLength(text)))}${truncateAnsi(text, col.resolvedWidth)}`
          : padRightVisible(text, col.resolvedWidth);
      })
      .join('  ');
    const line = padRightVisible(`${pointer}${cells}`, width);
    out.push(active ? `${ANSI.orangeBg}${line}${ANSI.reset}` : line);
  });

  while (out.length < viewport + 2) out.push('');
  if (rows.length > viewport) {
    const info = `${ANSI.subtle}Showing ${start + 1}–${Math.min(rows.length, start + viewport)} of ${rows.length}${ANSI.reset}`;
    out.push(padRightVisible(info, width));
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* Components: Text Input & Modal Overlay                                     */
/* -------------------------------------------------------------------------- */

export function renderInputField({
  value = '',
  placeholder = 'Type here…',
  focused = true,
  width = 48,
  error = '',
} = {}) {
  const inner = Math.max(10, width - 4);
  const shown = value
    ? `${ANSI.cream}${truncateText(value, inner - 1)}${focused ? `${ANSI.orange}▏${ANSI.reset}` : ''}`
    : `${ANSI.subtle}${truncateText(placeholder, inner - 1)}${focused ? `${ANSI.orange}▏${ANSI.reset}` : ''}`;
  const border = error ? ANSI.red : focused ? ANSI.orange : ANSI.subtle;
  const lines = drawBox([shown], {
    width,
    borderColor: border,
    paddingX: 1,
    bg: ANSI.panelBg,
  });
  if (error) {
    lines.push(`${ANSI.red}✖ ${truncateText(error, width - 2)}${ANSI.reset}`);
  }
  return lines;
}

export function renderBadge(text, tone = 'muted') {
  const palette = {
    green: [ANSI.green, '●'],
    amber: [ANSI.amber, '◐'],
    red: [ANSI.red, '✖'],
    orange: [ANSI.orangeSoft, '◆'],
    blue: [ANSI.blue, '•'],
    muted: [ANSI.muted, '○'],
  };
  const [color, dot] = palette[tone] || palette.muted;
  return `${color}${dot} ${text}${ANSI.reset}`;
}

export function renderToast(toast) {
  if (!toast || !toast.message) return '';
  const tones = {
    success: [ANSI.green, ANSI.greenBg, '✓'],
    error: [ANSI.red, ANSI.redBg, '✖'],
    warning: [ANSI.amber, ANSI.amberBg, '⚠'],
    info: [ANSI.orangeSoft, ANSI.orangeBg, '•'],
  };
  const [fg, bg, icon] = tones[toast.tone] || tones.info;
  return `${bg} ${fg}${ANSI.bold}${icon}${ANSI.reset}${bg} ${ANSI.cream}${toast.message}${ANSI.reset}${bg} ${ANSI.reset}`;
}

export function renderKeyHints(hints = []) {
  return hints
    .map(([key, label]) => `${ANSI.orangeBg} ${ANSI.bold}${ANSI.cream}${key}${ANSI.reset} ${ANSI.muted}${label}${ANSI.reset}`)
    .join('  ');
}

/**
 * Composites a modal box centered over an array of base screen lines.
 */
export function compositeOverlay(baseLines, modalLines, { width, height } = {}) {
  const out = [...baseLines];
  const totalH = Math.max(out.length, height || out.length);
  while (out.length < totalH) out.push(' '.repeat(width || 80));

  const modalH = modalLines.length;
  const modalW = modalLines.reduce((m, l) => Math.max(m, visibleLength(l)), 0);
  const startY = Math.max(1, Math.floor((totalH - modalH) / 2));
  const startX = Math.max(0, Math.floor(((width || 80) - modalW) / 2));

  for (let i = 0; i < modalH; i += 1) {
    const rowIdx = startY + i;
    if (rowIdx >= out.length) break;
    const plain = stripAnsi(out[rowIdx]).padEnd(width || 80);
    const left = plain.slice(0, startX);
    const right = plain.slice(startX + modalW);
    out[rowIdx] = `${ANSI.subtle}${left}${ANSI.reset}${modalLines[i]}${ANSI.subtle}${right}${ANSI.reset}`;
  }
  return out;
}
