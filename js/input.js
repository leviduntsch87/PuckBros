// Keyboard + gamepad input, normalised into one per-frame snapshot.

const GAME_KEYS = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Tab']);

export class Input {
  constructor() {
    this.down = new Set();
    this.pressed = new Set();
    this.padPrev = [];
    window.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (!this.down.has(e.code)) this.pressed.add(e.code);
      this.down.add(e.code);
    });
    window.addEventListener('keyup', (e) => {
      this.down.delete(e.code);
    });
    window.addEventListener('blur', () => this.down.clear());
  }

  key(...codes) {
    return codes.some((c) => this.down.has(c));
  }
  hit(...codes) {
    return codes.some((c) => this.pressed.has(c));
  }

  poll() {
    let fwd = 0;
    let right = 0;
    if (this.key('KeyW', 'ArrowUp')) fwd += 1;
    if (this.key('KeyS', 'ArrowDown')) fwd -= 1;
    if (this.key('KeyD', 'ArrowRight')) right += 1;
    if (this.key('KeyA', 'ArrowLeft')) right -= 1;
    const l = Math.hypot(fwd, right);
    if (l > 1) {
      fwd /= l;
      right /= l;
    }
    const s = {
      fwd,
      right,
      sprint: this.key('ShiftLeft', 'ShiftRight'),
      back: this.key('KeyX'),
      stop: this.key('KeyQ'),
      shoot: this.key('Space', 'KeyJ'),
      shootPressed: this.hit('Space', 'KeyJ'),
      passPressed: this.hit('KeyF', 'KeyK'),
      stopPressed: this.hit('KeyQ'),
      switchPressed: this.hit('KeyE', 'Tab'),
      goaliePressed: this.hit('KeyG'),
      cyclePressed: this.hit('KeyR'),
      cameraPressed: this.hit('KeyC'),
      pausePressed: this.hit('KeyP', 'Escape'),
      anyPressed: this.pressed.size > 0,
    };

    // gamepad
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads && [...pads].find((p) => p && p.connected);
    if (pad) {
      const b = (i) => !!(pad.buttons[i] && pad.buttons[i].pressed);
      const edge = (i) => b(i) && !this.padPrev[i];
      const ax = pad.axes[0] || 0;
      const ay = pad.axes[1] || 0;
      const mag = Math.hypot(ax, ay);
      if (mag > 0.18) {
        s.right = ax;
        s.fwd = -ay;
      }
      s.sprint ||= b(5);
      s.back ||= b(4) || b(6);
      s.stop ||= b(1);
      s.shoot ||= b(0) || b(7);
      s.shootPressed ||= edge(0) || edge(7);
      s.passPressed ||= edge(2);
      s.stopPressed ||= edge(1);
      s.switchPressed ||= edge(3);
      s.goaliePressed ||= edge(8);
      s.cyclePressed ||= edge(15) || edge(14);
      s.cameraPressed ||= edge(13);
      s.pausePressed ||= edge(9);
      s.anyPressed ||= pad.buttons.some((x, i) => x.pressed && !this.padPrev[i]);
      this.padPrev = pad.buttons.map((x) => x.pressed);
    }
    this.pressed.clear();
    return s;
  }
}
