/**
 * INPUT REDUNDANCY — the client half.
 *
 * THE BUG
 * -------
 * The client sent exactly ONE input command per packet: the state it was
 * holding at that instant. The server was strictly "latest wins" — a command
 * whose sequence was not newer than the newest it had seen was refused — so
 * a packet that never arrived took its RISING EDGE with it. A jump pressed
 * on a lost packet was never seen by the server, and no later packet could
 * recover it: by the time the next packet went out, the button was already
 * released, and the client only ever sent the state it was holding NOW.
 * The edge was gone FOREVER, not briefly.
 *
 * THE FIX
 * -------
 * Every packet carries the last few input commands instead of one, so a lost
 * packet's command is re-sent in the next one. The window is sent in
 * ASCENDING SEQUENCE ORDER, which is what lets the server apply them in the
 * order the player produced them: a command that arrives late is older than
 * the state the player has already reached, so the server honours its rising
 * edge but does not rewind the player's current state.
 *
 * WHY THE WINDOW IS SMALL AND FIXED
 * ---------------------------------
 * Every command in the window is a separate PLAYER_INPUT message, so the
 * window multiplies the client's message rate. The server refuses a socket
 * that sends more than 90 PLAYER_INPUT messages per second
 * (`server/src/index.ts`), and the client sends 20 commands per second, so
 * a window of 3 produces 60 messages per second — inside the limit with
 * room to spare. A wider window would have to be traded against that
 * limit, not ignored.
 *
 * The server accepts a command that is at most
 * `MAX_REDUNDANT_INPUT_AGE - 1` sequences behind the newest it has seen
 * (`server/src/session/playerInputRuntime.ts`). The two numbers have to
 * agree: a server window narrower than the client's would refuse exactly
 * the commands the client resends to recover a loss. They are pinned against
 * each other by `test/network/InputRedundancyParity.test.ts`.
 */
export const INPUT_REDUNDANCY_WINDOW = 3;

/**
 * How many commands a packet carries: the newest plus the redundant older
 * ones.
 *
 * `INPUT_REDUNDANCY_WINDOW + 1` because the window holds the older commands
 * and the message being sent is always included as its newest member. Naming
 * the two separately is what stopped the off-by-one: the window size alone
 * cannot say how many commands a wire message carries, and the old code's
 * `slice(0, -1)` had to infer it. A window of 3 is a message of 4.
 */
export const MAX_COMMANDS_PER_INPUT_MESSAGE = INPUT_REDUNDANCY_WINDOW + 1;

/**
 * The most REDUNDANT messages the client may send in one second.
 *
 * The redundancy is what the window adds ON TOP of the input itself: one
 * message per input tick, plus the older commands the window re-sends.
 *
 * The server refuses a socket that sends more than 90 PLAYER_INPUT messages
 * per second (`server/src/index.ts`, `RATE_LIMIT_RULES.PLAYER_INPUT`), and
 * a client that crosses that line has its inputs DROPPED — a far worse
 * failure than losing a redundancy window, because the player stops
 * moving.
 *
 * 40 is what a window of three costs at the 20 Hz the client sends today
 * (two redundant messages a tick), and it leaves the total under the
 * server's limit for any input rate up to 50 Hz. If the input rate is
 * raised past that, the redundancy is what gives: the client drops the
 * OLDEST commands of the window, because those are the ones a lost packet
 * would need recovered, and sends the newest regardless.
 */
export const MAX_REDUNDANCY_MESSAGES_PER_SECOND = 40;

/**
 * One input command as the client produced it.
 *
 * The shape is the wire shape of a PLAYER_INPUT message, minus the envelope:
 * `seq` and `ts` identify the command, `input` is the button state.
 */
export interface RedundantInputCommand {
  seq: number;
  ts: number;
  input: Record<string, unknown>;
}

/**
 * The rolling window of recent input commands.
 *
 * The window is NOT pruned by the server's acknowledgement. The
 * acknowledgement is the HIGHEST sequence the server processed, so a command
 * that was lost — and therefore never processed — sits BELOW it and would be
 * pruned by an ack-driven rule even though the server has never seen it.
 * The window is bounded by COUNT instead: every command is re-sent for
 * `size` packets after it was produced, which is what "recover one lost
 * packet" means.
 */
export class InputRedundancyWindow {
  private readonly commands: RedundantInputCommand[] = [];

  constructor(private readonly windowSize: number = INPUT_REDUNDANCY_WINDOW) {
    if (!Number.isInteger(windowSize) || windowSize < 1) {
      throw new Error(`InputRedundancyWindow size must be a positive integer, got ${windowSize}`);
    }
  }

  /**
   * Add the newest command and drop the oldest one past the window.
   *
   * The commands are kept in production order, which is ascending sequence
   * order: the client increments its sequence once per input tick and never
   * reuses one. A command whose sequence is already in the window is NOT
   * appended, for two reasons that are about what the window is FOR:
   *
   *   · It is a redundancy window, not a log. Sending the same sequence twice
   *     spends budget on a copy the server has already processed.
   *   · It keeps the window a strict suffix of the command stream. If a
   *     duplicate were admitted, the window would hold the sequence being
   *     sent AND one older than it, and the NEXT packet would re-send that
   *     older command again — a wire that walks backwards instead of forward.
   *     The server honours the newest sequence as the player's current state,
   *     so the oldest duplicate is exactly the one that would rewind it.
   */
  push(command: RedundantInputCommand): void {
    const newest = this.commands[this.commands.length - 1];
    if (newest && newest.seq === command.seq) return;
    const index = this.commands.findIndex((candidate) => candidate.seq === command.seq);
    if (index >= 0) this.commands.splice(index, 1);
    this.commands.push(command);
    while (this.commands.length > this.windowSize) {
      this.commands.shift();
    }
  }

  /**
   * The window, OLDEST FIRST, with the newest command included.
   *
   * This is what a sender puts in a PLAYER_INPUT message, and it is a COPY so
   * a caller cannot mutate the live window through the array it was given.
   *
   * The order is load-bearing: the server applies the commands in the order
   * they arrive, and a rising edge only means something if the press is seen
   * before the release.
   */
  snapshot(): readonly RedundantInputCommand[] {
    return [...this.commands];
  }

  get size(): number {
    return this.commands.length;
  }

  clear(): void {
    this.commands.length = 0;
  }
}
