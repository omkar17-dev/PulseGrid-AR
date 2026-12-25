import http from 'node:http';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = Number(process.env.PORT || 8080);
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ALLOWED_MODES = new Set(['team', 'free', 'survival']);
const MAX_ROOMS = 200;
const MAX_PLAYERS = 8;

const FIRE_COOLDOWN_MS = 180;
const RELOAD_MS = 1400;
const RESPAWN_MS = 3500;
const MAX_AMMO = 12;
const MAX_HP = 100;
const MAX_SHIELD = 50;
const TEAM_TARGET_SCORE = 20;
const FREE_TARGET_KILLS = 15;
const TICK_MS = Math.round(1000 / 15); // 15 Hz sync

/** @type {Map<string, any>} */
const rooms = new Map();

function randomCode() {
  let code = '';
  for (let i = 0; i < 5; i++) {
    code += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
  }
  return code;
}

function generateRoomCode() {
  for (let i = 0; i < 50; i++) {
    const code = randomCode();
    if (!rooms.has(code)) return code;
  }
  return null;
}

function sanitizeName(raw) {
  const cleaned = String(raw || 'Player')
    .replace(/[^\w\- ]+/g, '')
    .trim()
    .slice(0, 16);
  return cleaned || 'Player';
}

function clampNum(val, min, max) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : 0;
}

function send(ws, payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcast(room, payload, excludeId = null) {
  const raw = JSON.stringify(payload);
  for (const p of room.players.values()) {
    if (p.id !== excludeId && p.ws.readyState === WebSocket.OPEN) {
      p.ws.send(raw);
    }
  }
}

function pickBalancedTeam(room) {
  let cyan = 0;
  let green = 0;
  for (const p of room.players.values()) {
    if (p.team === 'cyan') cyan++;
    else green++;
  }
  return cyan <= green ? 'cyan' : 'green';
}

function serializePlayer(p) {
  return {
    id: p.id,
    name: p.name,
    team: p.team,
    hp: p.hp,
    shield: p.shield,
    ammo: p.ammo,
    reloading: p.reloadsAt > Date.now(),
    alive: p.alive,
    score: p.score,
    kills: p.kills,
    deaths: p.deaths,
    ready: p.ready,
    pos: p.pos,
    rot: p.rot,
  };
}

function serializeRoom(room) {
  return {
    code: room.code,
    mode: room.mode,
    status: room.status,
    hostId: room.hostId,
    wave: room.wave,
    teamScores: room.teamScores,
    players: [...room.players.values()].map(serializePlayer),
    drones: [...room.drones.values()],
  };
}

function finishReloadIfReady(p, now) {
  if (p.reloadsAt > 0 && now >= p.reloadsAt) {
    p.ammo = MAX_AMMO;
    p.reloadsAt = 0;
    send(p.ws, { type: 'reload_done', ammo: p.ammo });
  }
}

function spawnWaveDrones(room, wave) {
  room.drones.clear();
  const count = Math.min(3 + wave * 2, 16);
  for (let i = 0; i < count; i++) {
    const roll = (i + wave) % 6;
    const tier = roll === 5 && wave >= 2 ? 'heavy' : roll >= 3 ? 'striker' : 'scout';
    const hp = tier === 'heavy' ? 120 : tier === 'striker' ? 70 : 40;
    const angle = (Math.PI * 2 * i) / count;
    const radius = 5 + (i % 3) * 1.8;
    const id = `d_${wave}_${i}`;
    room.drones.set(id, {
      id,
      tier,
      hp,
      maxHp: hp,
      pos: [
        Number((Math.cos(angle) * radius).toFixed(2)),
        Number((1.2 + (i % 3) * 0.65).toFixed(2)),
        Number((Math.sin(angle) * radius).toFixed(2)),
      ],
    });
  }
}

function destroyRoomIfEmpty(room) {
  if (room.players.size === 0) {
    clearInterval(room.tickTimer);
    rooms.delete(room.code);
  }
}

function createRoom(mode) {
  const code = generateRoomCode();
  if (!code || rooms.size >= MAX_ROOMS) return null;

  const room = {
    code,
    mode: ALLOWED_MODES.has(mode) ? mode : 'team',
    status: 'lobby',
    hostId: null,
    wave: 1,
    teamScores: { cyan: 0, green: 0 },
    players: new Map(),
    drones: new Map(),
    dirty: false,
    tickTimer: null,
  };

  room.tickTimer = setInterval(() => {
    const now = Date.now();
    for (const p of room.players.values()) {
      finishReloadIfReady(p, now);
      if (!p.alive && p.respawnAt > 0 && now >= p.respawnAt) {
        p.alive = true;
        p.respawnAt = 0;
        p.hp = MAX_HP;
        p.shield = MAX_SHIELD;
        p.ammo = MAX_AMMO;
        p.reloadsAt = 0;
        p.shotCredits = 0;
        room.dirty = true;
        broadcast(room, { type: 'player_respawned', id: p.id, hp: p.hp, shield: p.shield });
      }
    }
    if (room.dirty) {
      room.dirty = false;
      broadcast(room, {
        type: 'snapshot',
        t: now,
        players: [...room.players.values()].map((p) => ({
          id: p.id,
          pos: p.pos,
          rot: p.rot,
          hp: p.hp,
          shield: p.shield,
          alive: p.alive,
          score: p.score,
        })),
      });
    }
  }, TICK_MS);

  rooms.set(code, room);
  return room;
}

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', rooms: rooms.size }));
    return;
  }
  res.writeHead(404);
  res.end('Not Found');
});

const wss = new WebSocketServer({ server, maxPayload: 4096 });

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  /** @type {any} */
  let currentRoom = null;
  /** @type {any} */
  let player = null;

  function leaveCurrentRoom() {
    if (!currentRoom || !player) return;
    currentRoom.players.delete(player.id);
    broadcast(currentRoom, { type: 'player_left', id: player.id });
    if (currentRoom.hostId === player.id) {
      const next = currentRoom.players.values().next().value;
      currentRoom.hostId = next ? next.id : null;
      if (currentRoom.hostId) {
        broadcast(currentRoom, { type: 'host_changed', hostId: currentRoom.hostId });
      }
    }
    destroyRoomIfEmpty(currentRoom);
    currentRoom = null;
    player = null;
  }

  function joinRoom(room, name) {
    if (room.players.size >= MAX_PLAYERS) {
      send(ws, { type: 'error', message: 'Room is full.' });
      return;
    }
    leaveCurrentRoom();
    const id = crypto.randomUUID().slice(0, 8);
    player = {
      id,
      ws,
      name: sanitizeName(name),
      team: pickBalancedTeam(room),
      hp: MAX_HP,
      shield: MAX_SHIELD,
      ammo: MAX_AMMO,
      reloadsAt: 0,
      lastFireAt: 0,
      shotCredits: 0,
      alive: true,
      respawnAt: 0,
      score: 0,
      kills: 0,
      deaths: 0,
      ready: false,
      pos: [0, 1.5, 0],
      rot: [0, 0],
    };
    currentRoom = room;
    room.players.set(id, player);
    if (!room.hostId) room.hostId = id;

    send(ws, { type: 'room_joined', you: id, room: serializeRoom(room) });
    broadcast(room, { type: 'player_joined', player: serializePlayer(player) }, id);
  }

  ws.on('message', (rawBuf) => {
    let msg;
    try {
      msg = JSON.parse(rawBuf.toString());
    } catch {
      return;
    }
    const now = Date.now();

    if (msg.type === 'create_room') {
      const room = createRoom(msg.mode);
      if (!room) {
        send(ws, { type: 'error', message: 'Server room capacity reached.' });
        return;
      }
      joinRoom(room, msg.name);
      return;
    }

    if (msg.type === 'join_room') {
      const code = String(msg.code || '').toUpperCase().trim();
      const room = rooms.get(code);
      if (!room) {
        send(ws, { type: 'error', message: `Room ${code} not found.` });
        return;
      }
      joinRoom(room, msg.name);
      return;
    }

    if (!currentRoom || !player) return;

    if (msg.type === 'switch_team' && currentRoom.status === 'lobby') {
      player.team = msg.team === 'green' ? 'green' : 'cyan';
      broadcast(currentRoom, { type: 'player_updated', player: serializePlayer(player) });
      return;
    }

    if (msg.type === 'set_ready' && currentRoom.status === 'lobby') {
      player.ready = Boolean(msg.ready);
      broadcast(currentRoom, { type: 'player_updated', player: serializePlayer(player) });
      return;
    }

    if (msg.type === 'start_match') {
      if (currentRoom.hostId !== player.id) return;
      currentRoom.status = 'playing';
      currentRoom.wave = 1;
      currentRoom.teamScores = { cyan: 0, green: 0 };
      currentRoom.drones.clear();
      for (const p of currentRoom.players.values()) {
        p.hp = MAX_HP;
        p.shield = MAX_SHIELD;
        p.ammo = MAX_AMMO;
        p.reloadsAt = 0;
        p.shotCredits = 0;
        p.alive = true;
        p.respawnAt = 0;
        p.score = 0;
        p.kills = 0;
        p.deaths = 0;
      }
      if (currentRoom.mode === 'survival') {
        spawnWaveDrones(currentRoom, 1);
      }
      broadcast(currentRoom, { type: 'match_started', room: serializeRoom(currentRoom) });
      return;
    }

    if (msg.type === 'state_update') {
      if (Array.isArray(msg.pos) && msg.pos.length === 3) {
        player.pos = [
          clampNum(msg.pos[0], -40, 40),
          clampNum(msg.pos[1], -5, 10),
          clampNum(msg.pos[2], -40, 40),
        ];
      }
      if (Array.isArray(msg.rot) && msg.rot.length === 2) {
        player.rot = [
          clampNum(msg.rot[0], -Math.PI * 2, Math.PI * 2),
          clampNum(msg.rot[1], -Math.PI, Math.PI),
        ];
      }
      currentRoom.dirty = true;
      return;
    }

    if (currentRoom.status !== 'playing') return;

    if (msg.type === 'fire') {
      finishReloadIfReady(player, now);
      if (!player.alive || player.reloadsAt > 0 || player.ammo <= 0) return;
      if (now - player.lastFireAt < FIRE_COOLDOWN_MS) return;

      player.ammo -= 1;
      player.lastFireAt = now;
      player.shotCredits = Math.min(player.shotCredits + 1, 2);
      broadcast(currentRoom, { type: 'player_fired', id: player.id, ammo: player.ammo });
      return;
    }

    if (msg.type === 'reload') {
      if (!player.alive || player.reloadsAt > 0 || player.ammo >= MAX_AMMO) return;
      player.reloadsAt = now + RELOAD_MS;
      send(ws, { type: 'reload_started', durationMs: RELOAD_MS });
      return;
    }

    if (msg.type === 'hit_claim') {
      if (!player.alive || player.shotCredits <= 0) return;
      player.shotCredits -= 1;

      const isCrit = Boolean(msg.crit);
      const dmg = isCrit ? 40 : 22;

      if (msg.targetType === 'drone' && currentRoom.mode === 'survival') {
        const drone = currentRoom.drones.get(String(msg.targetId || ''));
        if (!drone) return;
        drone.hp -= dmg;
        if (drone.hp <= 0) {
          currentRoom.drones.delete(drone.id);
          const pts = drone.tier === 'heavy' ? 300 : drone.tier === 'striker' ? 180 : 100;
          player.score += pts;
          broadcast(currentRoom, {
            type: 'drone_eliminated',
            droneId: drone.id,
            by: player.id,
            score: player.score,
          });
          if (currentRoom.drones.size === 0) {
            currentRoom.wave += 1;
            spawnWaveDrones(currentRoom, currentRoom.wave);
            broadcast(currentRoom, {
              type: 'wave_started',
              wave: currentRoom.wave,
              drones: [...currentRoom.drones.values()],
            });
          }
        } else {
          broadcast(currentRoom, {
            type: 'drone_damaged',
            droneId: drone.id,
            hp: drone.hp,
            crit: isCrit,
          });
        }
        return;
      }

      if (msg.targetType === 'player' && currentRoom.mode !== 'survival') {
        const target = currentRoom.players.get(String(msg.targetId || ''));
        if (!target || !target.alive || target.id === player.id) return;
        if (currentRoom.mode === 'team' && target.team === player.team) return;

        let rem = dmg;
        if (target.shield > 0) {
          const absorbed = Math.min(target.shield, rem);
          target.shield -= absorbed;
          rem -= absorbed;
        }
        target.hp = Math.max(0, target.hp - rem);
        currentRoom.dirty = true;

        broadcast(currentRoom, {
          type: 'player_damaged',
          targetId: target.id,
          by: player.id,
          hp: target.hp,
          shield: target.shield,
          crit: isCrit,
        });

        if (target.hp <= 0) {
          target.alive = false;
          target.deaths += 1;
          target.respawnAt = now + RESPAWN_MS;
          player.kills += 1;
          player.score += isCrit ? 150 : 100;

          if (currentRoom.mode === 'team') {
            currentRoom.teamScores[player.team] += 1;
          }

          broadcast(currentRoom, {
            type: 'player_eliminated',
            targetId: target.id,
            by: player.id,
            teamScores: currentRoom.teamScores,
            kills: player.kills,
            score: player.score,
          });

          const teamWon =
            currentRoom.mode === 'team' &&
            currentRoom.teamScores[player.team] >= TEAM_TARGET_SCORE;
          const freeWon =
            currentRoom.mode === 'free' && player.kills >= FREE_TARGET_KILLS;

          if (teamWon || freeWon) {
            currentRoom.status = 'ended';
            broadcast(currentRoom, {
              type: 'match_ended',
              winner: teamWon ? player.team : player.id,
              room: serializeRoom(currentRoom),
            });
          }
        }
      }
    }
  });

  ws.on('close', leaveCurrentRoom);
  ws.on('error', leaveCurrentRoom);
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) {
      ws.terminate();
      continue;
    }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);

wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log(`PulseGrid AR server listening on port ${PORT}`);
});
