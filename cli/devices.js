import readline from 'node:readline';

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const ORANGE = '\x1b[38;2;217;87;43m';
const ORANGE_BG = '\x1b[48;2;54;31;23m';
const GREEN = '\x1b[38;2;72;168;124m';
const AMBER = '\x1b[38;2;232;168;74m';
const RED = '\x1b[38;2;226;102;86m';
const RED_BG = '\x1b[48;2;64;26;24m';
const CREAM = '\x1b[38;2;247;243;234m';
const MUTED = '\x1b[38;2;152;143;131m';

const ALT_ENTER = '\x1b[?1049h';
const ALT_LEAVE = '\x1b[?1049l';
const CURSOR_HIDE = '\x1b[?25l';
const CURSOR_SHOW = '\x1b[?25h';
const SCREEN_CLEAR = '\x1b[2J\x1b[H';

const ANSI_RE = /\x1b\[[0-9;]*m/g;

const KIND_BADGES = {
  phone: 'PHONE',
  tablet: 'TABLET',
  laptop: 'LAPTOP',
  desktop: 'DESKTOP',
};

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

function padRightVisible(text, width) {
  const len = visibleLength(text);
  if (len >= width) return text;
  return `${text}${' '.repeat(width - len)}`;
}

function boxTop(width, title = '') {
  if (!title) {
    return `  ${ORANGE}╭${'─'.repeat(width)}╮${RESET}`;
  }
  const label = ` ${title} `;
  const plainLen = visibleLength(label);
  const rightFill = Math.max(0, width - 2 - plainLen);
  return `  ${ORANGE}╭──${RESET}${BOLD}${ORANGE}${label}${RESET}${ORANGE}${'─'.repeat(rightFill)}╮${RESET}`;
}

function boxSep(width) {
  return `  ${ORANGE}├${'─'.repeat(width)}┤${RESET}`;
}

function boxBottom(width) {
  return `  ${ORANGE}╰${'─'.repeat(width)}╯${RESET}`;
}

function boxRow(content, width, bg = '') {
  const padded = padRightVisible(content, width - 2);
  if (bg) {
    return `  ${ORANGE}│${RESET}${bg} ${padded} ${RESET}${ORANGE}│${RESET}`;
  }
  return `  ${ORANGE}│${RESET} ${padded} ${ORANGE}│${RESET}`;
}

function formatStatusBadge(device) {
  if (device.online && device.authenticated) {
    return `${GREEN}● ONLINE · VERIFIED${RESET}`;
  }
  if (device.online) {
    return `${AMBER}◐ ONLINE · PENDING${RESET}`;
  }
  return `${MUTED}○ OFFLINE · TOKEN${RESET}`;
}

function formatKindBadge(kind) {
  const label = KIND_BADGES[kind] || 'DEVICE';
  return label.padEnd(7);
}

function shortId(id) {
  const value = String(id ?? '');
  return value.length > 10 ? value.slice(0, 10) : value;
}

/**
 * Pure renderer for the interactive Device Manager view.
 */
export function renderDeviceManagerView({
  devices = [],
  mode = 'list',
  selectedIndex = 0,
  actionIndex = 0,
  confirmIndex = 1,
  targetDevice = null,
  statusMessage = null,
  statusTone = 'info',
  columns = 80,
} = {}) {
  const width = Math.max(54, Math.min(76, (Number(columns) || 80) - 6));
  const inner = width - 2;
  const lines = [];

  lines.push('');
  lines.push(boxTop(width, '▣  PARCEL · DEVICE MANAGER'));
  lines.push(
    boxRow(
      `${DIM}Manage connected devices and revoke file-sharing access${RESET}`,
      width
    )
  );
  lines.push(boxSep(width));

  if (mode === 'list') {
    const onlineCount = devices.filter((d) => d.online).length;
    const tokenCount = devices.filter((d) => d.hasToken).length;
    lines.push(
      boxRow(
        `${CREAM}${BOLD}${devices.length}${RESET} ${MUTED}${devices.length === 1 ? 'device' : 'devices'}${RESET}` +
          `   ${GREEN}${onlineCount} online${RESET}` +
          `   ${ORANGE}${tokenCount} verified ${tokenCount === 1 ? 'token' : 'tokens'}${RESET}`,
        width
      )
    );
    lines.push(boxRow('', width));

    if (devices.length === 0) {
      lines.push(boxRow(`${MUTED}No devices are currently connected or holding access.${RESET}`, width));
      lines.push(boxRow(`${DIM}Open Parcel on your laptop or phone to see it appear here.${RESET}`, width));
    } else {
      const clampedIndex = Math.max(0, Math.min(selectedIndex, devices.length - 1));
      const statusColWidth = 19;
      const kindColWidth = 7;
      const idColWidth = 10;
      const nameMax = Math.max(10, inner - 3 - kindColWidth - 2 - statusColWidth - 2 - idColWidth - 2);

      const header =
        `   ${DIM}${'DEVICE'.padEnd(nameMax)}  ${'TYPE'.padEnd(kindColWidth)}  ${'STATUS'.padEnd(statusColWidth)}  ID${RESET}`;
      lines.push(boxRow(header, width));

      devices.forEach((device, idx) => {
        const active = idx === clampedIndex;
        const pointer = active ? `${ORANGE}❯${RESET}` : ' ';
        const namePlain = truncateText(device.name || 'Unnamed', nameMax).padEnd(nameMax);
        const name = active ? `${BOLD}${CREAM}${namePlain}${RESET}` : `${CREAM}${namePlain}${RESET}`;
        const kind = `${MUTED}${formatKindBadge(device.kind)}${RESET}`;
        const status = padRightVisible(formatStatusBadge(device), statusColWidth);
        const idText = `${DIM}${shortId(device.id).padEnd(idColWidth)}${RESET}`;
        const row = `${pointer}  ${name}  ${kind}  ${status}  ${idText}`;
        lines.push(boxRow(row, width, active ? ORANGE_BG : ''));
      });
    }
  } else if (mode === 'action' && targetDevice) {
    lines.push(
      boxRow(
        `${BOLD}${CREAM}${truncateText(targetDevice.name || 'Unnamed', inner - 16)}${RESET}` +
          `  ${MUTED}[${formatKindBadge(targetDevice.kind).trim()}]${RESET}`,
        width
      )
    );
    lines.push(
      boxRow(
        `${formatStatusBadge(targetDevice)}   ${DIM}ID: ${targetDevice.id}${RESET}`,
        width
      )
    );
    lines.push(boxRow('', width));
    lines.push(boxRow(`${MUTED}Choose an action:${RESET}`, width));
    const isPending = targetDevice.online && !targetDevice.authenticated;
    const options = isPending
      ? [
          { label: 'Approve device now', kind: 'approve' },
          { label: 'Reject & disconnect device', kind: 'reject' },
          { label: 'Back to device list', kind: 'back' },
        ]
      : [
          { label: 'Revoke access & disconnect device', kind: 'revoke' },
          { label: 'Back to device list', kind: 'back' },
        ];
    options.forEach((opt, idx) => {
      const active = idx === actionIndex;
      const danger = opt.kind === 'revoke' || opt.kind === 'reject';
      const approve = opt.kind === 'approve';
      const pointerColor = approve ? GREEN : danger ? RED : ORANGE;
      const pointer = active ? `${pointerColor}❯${RESET}` : ' ';
      const text = active
        ? `${BOLD}${approve ? GREEN : danger ? RED : CREAM}${opt.label}${RESET}`
        : `${danger ? MUTED : CREAM}${opt.label}${RESET}`;
      const bg = active ? (danger ? RED_BG : ORANGE_BG) : '';
      lines.push(boxRow(`${pointer}  ${text}`, width, bg));
    });
  } else if (mode === 'confirm' && targetDevice) {
    lines.push(
      boxRow(
        `${RED}${BOLD}⚠  Confirm Access Revocation${RESET}`,
        width
      )
    );
    lines.push(boxRow('', width));
    lines.push(
      boxRow(
        `Remove ${BOLD}${CREAM}${truncateText(targetDevice.name || 'Unnamed', inner - 20)}${RESET} from Parcel?`,
        width
      )
    );
    lines.push(
      boxRow(
        `${DIM}This invalidates its access token, blocks /api/files* viewing,${RESET}`,
        width
      )
    );
    lines.push(
      boxRow(
        `${DIM}and immediately disconnects its live session.${RESET}`,
        width
      )
    );
    lines.push(boxRow('', width));
    const options = [
      { label: 'Yes, revoke access now', danger: true },
      { label: 'Cancel and go back', danger: false },
    ];
    options.forEach((opt, idx) => {
      const active = idx === confirmIndex;
      const pointer = active ? `${opt.danger ? RED : ORANGE}❯${RESET}` : ' ';
      const text = active
        ? `${BOLD}${opt.danger ? RED : CREAM}${opt.label}${RESET}`
        : `${CREAM}${opt.label}${RESET}`;
      const bg = active ? (opt.danger ? RED_BG : ORANGE_BG) : '';
      lines.push(boxRow(`${pointer}  ${text}`, width, bg));
    });
  }

  if (statusMessage) {
    lines.push(boxSep(width));
    const color = statusTone === 'success' ? GREEN : statusTone === 'error' ? RED : AMBER;
    const prefix = statusTone === 'success' ? '✓' : statusTone === 'error' ? '✖' : '•';
    lines.push(
      boxRow(`${color}${prefix} ${truncateText(statusMessage, inner - 2)}${RESET}`, width)
    );
  }

  lines.push(boxSep(width));
  let hints = '';
  if (mode === 'list') {
    hints = `${BOLD}↑/↓${RESET}${DIM} Select  ${RESET}${BOLD}Enter${RESET}${DIM} Manage  ${RESET}${BOLD}R${RESET}${DIM} Refresh  ${RESET}${BOLD}Q/Esc${RESET}${DIM} Back${RESET}`;
  } else if (mode === 'action') {
    hints = `${BOLD}↑/↓${RESET}${DIM} Select  ${RESET}${BOLD}Enter${RESET}${DIM} Continue  ${RESET}${BOLD}Esc${RESET}${DIM} Back${RESET}`;
  } else {
    hints = `${BOLD}↑/↓${RESET}${DIM} Select  ${RESET}${BOLD}Y${RESET}${DIM} Revoke  ${RESET}${BOLD}N/Esc${RESET}${DIM} Cancel${RESET}`;
  }
  lines.push(boxRow(hints, width));
  lines.push(boxBottom(width));
  lines.push('');

  return `${lines.join('\n')}\n`;
}

/**
 * Opens an interactive terminal device manager using raw keypress events.
 * Resolves with a list of summary messages for any revoked devices.
 */
export function openDeviceManager({
  listDevices,
  revokeDevice,
  approveDevice,
  rejectDevice,
  onShutdown,
  input = process.stdin,
  output = process.stdout,
}) {
  return new Promise((resolve) => {
    const canRaw = Boolean(input.isTTY && typeof input.setRawMode === 'function');
    if (!canRaw || !output.isTTY) {
      resolve({ revoked: [], aborted: false });
      return;
    }

    readline.emitKeypressEvents(input);
    const wasRaw = Boolean(input.isRaw);
    input.setRawMode(true);
    input.resume();

    let mode = 'list';
    let devices = listDevices();
    let selectedIndex = 0;
    let actionIndex = 0;
    let confirmIndex = 1; // Default to Cancel for safety.
    let targetDevice = null;
    let statusMessage = null;
    let statusTone = 'info';
    let finished = false;
    const revoked = [];

    function syncDevices() {
      devices = listDevices();
      if (devices.length === 0) {
        selectedIndex = 0;
      } else if (selectedIndex >= devices.length) {
        selectedIndex = devices.length - 1;
      }
      if (targetDevice) {
        const updated = devices.find((d) => d.id === targetDevice.id);
        if (updated) targetDevice = updated;
      }
    }

    function render() {
      if (finished) return;
      const frame = renderDeviceManagerView({
        devices,
        mode,
        selectedIndex,
        actionIndex,
        confirmIndex,
        targetDevice,
        statusMessage,
        statusTone,
        columns: output.columns || 80,
      });
      output.write(`${SCREEN_CLEAR}${frame}`);
    }

    function cleanup(aborted = false) {
      if (finished) return;
      finished = true;
      clearInterval(refreshTimer);
      input.off('keypress', onKeypress);
      output.off('resize', render);
      output.write(`${CURSOR_SHOW}${ALT_LEAVE}`);
      try {
        input.setRawMode(wasRaw);
      } catch {
        // Ignore if terminal detached.
      }
      resolve({ revoked, aborted });
    }

    function performRevoke() {
      if (!targetDevice) {
        mode = 'list';
        render();
        return;
      }
      const result = revokeDevice(targetDevice.id);
      if (result.ok) {
        const parts = [];
        if (result.revokedToken) parts.push('token revoked');
        if (result.closedSockets > 0) {
          parts.push(
            `${result.closedSockets} ${result.closedSockets === 1 ? 'session' : 'sessions'} disconnected`
          );
        }
        const detail = parts.length ? ` (${parts.join(', ')})` : '';
        const summary = `Revoked access for ${result.name}${detail}`;
        revoked.push(summary);
        statusMessage = summary;
        statusTone = 'success';
      } else {
        statusMessage = `${targetDevice.name || 'Device'} is no longer connected.`;
        statusTone = 'error';
      }
      targetDevice = null;
      mode = 'list';
      syncDevices();
      render();
    }

    function onKeypress(str, key) {
      if (finished) return;
      const k = key || {};
      if (k.ctrl && k.name === 'c') {
        cleanup(true);
        if (typeof onShutdown === 'function') onShutdown();
        return;
      }

      if (mode === 'list') {
        if (k.name === 'escape' || k.name === 'q') {
          cleanup(false);
          return;
        }
        if (k.name === 'r') {
          syncDevices();
          statusMessage = 'Refreshed device list.';
          statusTone = 'info';
          render();
          return;
        }
        if (k.name === 'up' || k.name === 'k') {
          if (devices.length > 0) {
            selectedIndex = (selectedIndex - 1 + devices.length) % devices.length;
            statusMessage = null;
            render();
          }
          return;
        }
        if (k.name === 'down' || k.name === 'j') {
          if (devices.length > 0) {
            selectedIndex = (selectedIndex + 1) % devices.length;
            statusMessage = null;
            render();
          }
          return;
        }
        if (k.name === 'return' || k.name === 'enter') {
          syncDevices();
          if (devices.length > 0) {
            targetDevice = devices[selectedIndex];
            actionIndex = 0;
            mode = 'action';
            statusMessage = null;
            render();
          }
        }
      } else if (mode === 'action') {
        const isPending = Boolean(targetDevice && targetDevice.online && !targetDevice.authenticated);
        const optionCount = isPending ? 3 : 2;
        if (k.name === 'escape' || k.name === 'q' || k.name === 'left' || k.name === 'b') {
          mode = 'list';
          targetDevice = null;
          render();
          return;
        }
        if (k.name === 'up' || k.name === 'k') {
          actionIndex = (actionIndex - 1 + optionCount) % optionCount;
          render();
          return;
        }
        if (k.name === 'down' || k.name === 'j') {
          actionIndex = (actionIndex + 1) % optionCount;
          render();
          return;
        }
        if (k.name === 'return' || k.name === 'enter') {
          if (isPending) {
            if (actionIndex === 0 && typeof approveDevice === 'function') {
              const res = approveDevice(targetDevice.id);
              statusMessage = res?.ok ? `Approved ${res.device.name}` : 'Device is no longer pending.';
              statusTone = res?.ok ? 'success' : 'error';
              targetDevice = null;
              mode = 'list';
              syncDevices();
              render();
            } else if (actionIndex === 1 && typeof rejectDevice === 'function') {
              const res = rejectDevice(targetDevice.id);
              statusMessage = res?.ok ? `Rejected ${res.name}` : 'Device is no longer pending.';
              statusTone = res?.ok ? 'success' : 'error';
              targetDevice = null;
              mode = 'list';
              syncDevices();
              render();
            } else {
              mode = 'list';
              targetDevice = null;
              render();
            }
          } else if (actionIndex === 0) {
            confirmIndex = 1; // Default to Cancel for safety.
            mode = 'confirm';
            render();
          } else {
            mode = 'list';
            targetDevice = null;
            render();
          }
        }
      } else if (mode === 'confirm') {
        if (k.name === 'escape' || k.name === 'n' || k.name === 'q') {
          mode = 'action';
          render();
          return;
        }
        if (k.name === 'y') {
          performRevoke();
          return;
        }
        if (k.name === 'up' || k.name === 'k' || k.name === 'down' || k.name === 'j') {
          confirmIndex = confirmIndex === 0 ? 1 : 0;
          render();
          return;
        }
        if (k.name === 'return' || k.name === 'enter') {
          if (confirmIndex === 0) {
            performRevoke();
          } else {
            mode = 'action';
            render();
          }
        }
      }
    }

    const refreshTimer = setInterval(() => {
      if (mode === 'list' && !finished) {
        syncDevices();
        render();
      }
    }, 2000);
    refreshTimer.unref?.();

    output.write(`${ALT_ENTER}${CURSOR_HIDE}`);
    output.on('resize', render);
    input.on('keypress', onKeypress);
    render();
  });
}
