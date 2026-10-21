# THE MEASUREMENT EVIDENCE
# ========================
#
# WHAT THIS DIRECTORY IS
# ----------------------
# The raw reports from the capacity measurement of 2026-10-21, one JSON per run. They
# are here so that the numbers that went into `server/src/system/RoomCapacity.ts`'s
# docblock can be checked against something, instead of being taken on trust.
#
# Each file is the full report the harness printed: the machine spec, the scenario,
# the client ledger, the process samples, the tick observation, the byte ledger and
# the verdict. The harness wrote them itself, so they are the primary record.
#
# THE MACHINE
# -----------
#   CPU       Intel(R) Core(TM) i7-6700K CPU @ 4.00GHz, 8 logical processors
#   RAM       31.9 GiB
#   OS        Windows 10.0.19045
#   Node      v24.14.1
#
#   A number without this is not a measurement. See the caveat below.
#
# THE HOST WAS SATURATED, AND EVERY NUMBER HERE IS READ WITH THAT IN MIND
# ----------------------------------------------------------------------
# The machine's own performance counter read 100% busy for the whole of every run:
# the wave runs eight agents on this one box, and the box was the bottleneck, not the
# server. The one-client baseline is the proof: the server could not hold its 60 Hz
# tick rate with ONE client connected, so the tick rate in these reports is a
# property of this host and not of the load.
#
# Two consequences for anyone reading the numbers:
#
#   · The server's CPU per SECOND is a LOWER bound. The server ticked at 16-32 Hz
#     instead of 60 Hz, so it did less work per second than it would at the nominal
#     rate. The RSS and the bandwidth are NOT affected by this — a snapshot is a
#     snapshot whether the tick rate is 60 Hz or 16 Hz — which is why the RSS curve
#     and the bandwidth curve are the numbers to use, and the CPU is the number to
#     re-measure on a quiet host.
#   · The harness does not "correct" the CPU for the host's load. A number adjusted
#     by a guess is not a measurement. The machine's load is printed beside the
#     server's so a reader can see the ratio.
#
# THE SCALE
# ---------
#   1 client    the baseline: one player in a persistent frontier, 30 s window
#   4 clients   the same, with four
#   8 clients   the `5knpc` scenario — the frontier at its mob ceiling
#   16 clients  the `multiplayer` scenario
#
# Every run spawned its OWN server on port 8099 (the wave's lead holds 8080), ran the
# scenario for a 30-second window, and shut the server down. The server ran the
# BUILT bundle in `server/dist`, the same shape a deployment runs — NOT ts-node,
# whose resident set is mostly the TypeScript compiler.
#
# HOW TO REPRODUCE
# ----------------
#   npm ci
#   npm run dev:contracts
#   npm --prefix server run build
#   node scripts/load-harness/index.mjs --scenario quick --clients 1 --seconds 30 \
#     --spawn --port 8099 --label my-label --json my-report.json
#
# On a QUIET machine. On a busy one, take the MINIMUM of several runs: the harness
# already takes the minimum of its own per-second samples, and the noise floor
# across runs is the lead's problem.
