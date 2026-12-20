import Std

/-! Counterexamples for d99712c8f. Only the paths reached by voice-usage-replay.mjs
are modeled. See VoiceAndUsage.md for the input abstractions and source locations. -/
namespace Verifier.VoiceAndUsage

namespace Voice

structure Mic where
  index : Nat
  name : String
  deriving DecidableEq, Repr

-- FFmpeg log lines after recognizing the prefix, section, digits and clean name.
inductive Row where
  | video | audio | item (mic : Mic)

def parse : Bool → List Row → List Mic
  | _, [] => []
  | _, .video :: tail => parse false tail
  | _, .audio :: tail => parse true tail
  | inAudio, .item m :: tail =>
    let rest := parse inAudio tail
    if inAudio && m.index ≤ 2147483647 && !m.name.isEmpty then m :: rest else rest

def listing (name : String) : List Row :=
  [.video, .item ⟨0, "Camera"⟩, .audio, .item ⟨0, name⟩]

structure Dialog where
  snapshot : List Mic
  live : List Mic

def reusable (devices : List Mic) (mic : Mic) : Bool :=
  match devices.filter (fun d => d.name == mic.name) with
  | [one] => one.index == mic.index
  | _ => false

-- Successful login, macOS, no active recorder. A missing selection or a
-- rejected cached index opens the menu instead of taking the reuse path.
def ask (devices : List Mic) (cached : Option Mic) : Bool :=
  !devices.isEmpty && !(cached.any (reusable devices))

def start (rows : List Row) : Option Dialog := do
  let ds := parse false rows
  guard (ask ds none)
  return ⟨ds, ds⟩

def relist (s : Dialog) (rows : List Row) : Dialog := { s with live := parse false rows }

def label (m : Mic) := s!"[{m.index}] {m.name}"

structure Launch where
  selected : Mic
  inputIndex : Nat
  cached : Option Mic
  deriving DecidableEq, Repr

-- Enter in the Pi selector returns a displayed label. The extension uses
-- labels.indexOf and the old devices array, then passes only the audio index.
def confirm (s : Dialog) (cursor : Nat) (aborted : Bool) : Option Launch := do
  let labels := s.snapshot.map label
  let picked ← labels[cursor]?
  guard (!aborted && !picked.isEmpty)
  let mic ← s.snapshot[labels.idxOf picked]?
  return ⟨mic, mic.index, if reusable s.snapshot mic then some mic else none⟩

def bound (devices : List Mic) (inputIndex : Nat) := devices.find? (fun d => d.index == inputIndex)

def trace (before after : String) : Option (Launch × Option Mic × Bool × Bool) := do
  let menu ← start (listing before)
  let current := relist menu (listing after)
  let launch ← confirm current 0 false
  -- The next F8 after cancellation and child close sees the same new list.
  return (launch, bound current.live launch.inputIndex, reusable current.live launch.selected,
    ask (parse false (listing after)) launch.cached)

def a : Mic := ⟨0, "A"⟩
def b : Mic := ⟨0, "B"⟩

def staleClaim : Prop :=
  trace "A" "A" = some (⟨a, 0, some a⟩, some a, true, false) ∧
  trace "A" "B" = some (⟨a, 0, some a⟩, some b, false, true) ∧
  a.name ≠ b.name

end Voice

namespace Quota

-- Positive half-up rounding and binary64 round-to-nearest-even, respectively.
def whole (n d : Nat) : Nat := (2 * n + d) / (2 * d)

def nearestEven (n d : Nat) : Nat :=
  let q := n / d
  let twice := 2 * (n % d)
  if twice < d then q else if twice > d || q % 2 == 1 then q + 1 else q

-- A single CREDIT_LIMIT, unit 3, finite nonnegative fields. Hours have
-- denominator 256 and percentage has denominator 2 in the replay inputs.
structure Bucket where
  minutes : Nat
  leftTwice : Nat
  limit : Nat
  deriving DecidableEq, Repr

def normalize (unit hours256 usedTwice : Nat) : Option Bucket := do
  guard (unit == 3)
  let minutes := if hours256 == 0 then 300 else whole (hours256 * 60) 256
  let clipped := min 200 usedTwice
  return ⟨minutes, 200 - clipped, 100⟩

def detailHours (b : Bucket) : Nat := if b.minutes == 300 then 5 else whole b.minutes 60

-- Express the duration shown by the default statusline in minutes; all exact
-- week/day/hour multiples retain their value. A falsey duration uses the 5h fallback.
def compactMinutes (b : Bucket) : Nat := if b.minutes == 0 then 5 * 60 else b.minutes

def windowTrace (hours256 : Nat) : Option (Nat × Nat × Nat) := do
  let b ← normalize 3 hours256 0
  guard (b.limit != 0)
  return (b.minutes, detailHours b * 60, compactMinutes b)

def windowClaim : Prop :=
  2 * 60 < 256 ∧ windowTrace 1 = some (0, 0, 300) ∧
  windowTrace (5 * 256) = some (300, 300, 300)

-- For the witness, division (left / limit) lies in [1/8, 1/4) with ULP 2^-55.
-- The product of that rounded quotient and 100 lies in [8, 16) with ULP 2^-49.
-- These guards check the binades rather than assuming the witness is in range.
def percentageTrace (usedTwice : Nat) : Option (Nat × Nat × Nat × Nat) := do
  let b ← normalize 3 (5 * 256) usedTwice
  guard (b.limit != 0)
  let n := b.leftTwice
  let d := 2 * b.limit
  guard (d ≤ n * 8 && n * 4 < d)
  let quotient := nearestEven (n * 2^55) d
  let product := quotient * 100
  guard (8 * 2^55 ≤ product && product < 16 * 2^55)
  let rounded := nearestEven product (2^(55-49))
  guard (rounded ≤ 100 * 2^49)
  -- For positive values toFixed(0) and Math.round both round ties upward.
  return (n, rounded, whole n 2, whole rounded (2^49))

def percentClaim : Prop :=
  171 ≤ 200 ∧ percentageTrace 171 = some (29, 29 * 2^48 - 1, 15, 14) ∧
  whole 29 2 ≠ whole (29 * 2^48 - 1) (2^49)

end Quota

namespace Plan

-- Finite, nonnegative, exactly represented integer milliseconds. Missing or
-- zero dates are ignored; values beyond TimeClip make toISOString throw.
def dateMax : Nat := 8640000000000000

def renewal (ms : Option Nat) : Except Unit (Option Nat) :=
  match ms with
  | none | some 0 => .ok none
  | some t => if t ≤ dateMax then .ok (some t) else .error ()

structure Row where
  product : String
  valid : Bool
  current : Bool
  expiry : Option Nat

-- In this input class all rows have nonempty names and both status fields.
-- Hence neither of the fallbacks for missing fields can match.
def candidate (row : Row) : Except Unit (Row × Option Nat) := do
  let time ← renewal row.expiry
  return (row, time)

def selectPlan (rows : List Row) : Except Unit (Option String) := do
  let candidates ← rows.mapM candidate
  let best := candidates.find? (fun (row, _) => row.current && row.valid)
  return best.map (fun (row, _) => row.product)

def reportPlan (rows : List Row) : Option String :=
  match selectPlan rows with
  | .error _ => none
  | .ok chosen => chosen

def rows (pastTime : Nat) : List Row :=
  [⟨"Active", true, true, none⟩, ⟨"Past", false, false, some pastTime⟩]

def throws (rows : List Row) : Bool :=
  match selectPlan rows with
  | .error _ => true
  | .ok _ => false

def renewalClaim : Prop :=
  0 < dateMax + 1 ∧ dateMax + 1 ≤ 2^53 - 1 ∧
  ((rows (dateMax + 1)).filter (fun r => r.current && r.valid)).map Row.product = ["Active"] ∧
  reportPlan (rows dateMax) = some "Active" ∧
  throws (rows (dateMax + 1)) = true ∧ reportPlan (rows (dateMax + 1)) = none

end Plan

theorem confirmedNameDiffersFromLiveInput : Voice.staleClaim := by
  unfold Voice.staleClaim
  decide +kernel

theorem explicitWindowReplacedByFallback : Quota.windowClaim := by
  unfold Quota.windowClaim
  decide +kernel

theorem remainingDisplaysDisagree : Quota.percentClaim := by
  unfold Quota.percentClaim
  decide +kernel

theorem inactiveRenewalDropsActivePlan : Plan.renewalClaim := by
  unfold Plan.renewalClaim
  decide +kernel

end Verifier.VoiceAndUsage

#print axioms Verifier.VoiceAndUsage.confirmedNameDiffersFromLiveInput
#print axioms Verifier.VoiceAndUsage.explicitWindowReplacedByFallback
#print axioms Verifier.VoiceAndUsage.remainingDisplaysDisagree
#print axioms Verifier.VoiceAndUsage.inactiveRenewalDropsActivePlan
