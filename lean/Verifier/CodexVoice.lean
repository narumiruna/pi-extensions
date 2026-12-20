import Std

namespace Verifier.CodexVoice

-- recorder.ts:3–5, 75–109. All inputs here are aligned s16le samples.
-- A run holds (sample count, absolute sample value). Frame boundaries are separate.
abbrev Packet := List (Nat × Nat)

def byteCount (p : Packet) := 2 * (p.map Prod.fst).sum
def packetPeak (p : Packet) := (p.map Prod.snd).max?.getD 0

structure Mic where
  bytes : Nat := 0
  peak : Nat := 0
  silent : Bool := true
  aborted : Bool := false
  failed : Bool := false
  killAt : Option Nat := none
  deriving DecidableEq

-- The first nonempty packet arrives before the opening timer in every trace.
def receive (m : Mic) (p : Packet) : Mic :=
  if m.aborted || m.failed || byteCount p == 0 then m
  else { m with bytes := m.bytes + byteCount p, peak := packetPeak p,
                silent := m.silent && packetPeak p == 0 }

-- With no close or kill event yet, an armed kill timer means stop already sent q.
def stop (m : Mic) (ms : Nat) : Mic :=
  if m.killAt.isSome then m else { m with killAt := some (ms + 2000) }

def pipeError (m : Mic) (ms : Nat) : Mic := stop { m with failed := true } ms

-- recorder.ts:114–124 resolves the audio promise before wav() writes its header.
def accepted (m : Mic) (exitCode : Nat) : Bool :=
  !(m.aborted || m.failed || m.killAt.isNone || exitCode != 0 || m.bytes % 2 != 0 ||
    m.bytes < 24000 * 2 / 2 || m.silent)

def fitsUInt32 (n : Nat) : Bool := n < 2^32

def reachesUpload (m : Mic) : Bool :=
  accepted m 0 && fitsUInt32 (m.bytes + 36) && fitsUInt32 m.bytes

-- index.ts:13–22, 51–85. Before the close callback, phase can be record or stop.
structure Overlay where
  mic : Mic := {}
  recording : Bool := true
  meter : List Bool := List.replicate 16 false
  deriving DecidableEq

def showRec (o : Overlay) : Bool := o.recording && o.mic.bytes > 0

def transcribeHint (o : Overlay) (width : Nat) : Bool := showRec o && width - 3 >= 24

def refresh (o : Overlay) : Overlay :=
  if showRec o then { o with meter := o.meter.tail ++ [o.mic.peak != 0] } else o

def silentWarning (o : Overlay) (width labelWidth : Nat) : Bool :=
  let bars := min o.meter.length (width - 3 - labelWidth - 1)
  showRec o && o.mic.bytes / 48000 >= 2 && o.meter == List.replicate 16 false && bars >= 6

-- Parsed Kitty functional key: ESC [ number ; modifier : event ~ .
structure Key where
  number : Nat
  modifier : Nat
  event : Nat

def press : Key := ⟨19, 1, 1⟩
def autoRepeat : Key := ⟨19, 1, 2⟩

-- pi-tui keys.js:481–516,536–546,954–971, restricted to unmodified function keys.
def matchesF8 (k : Key) : Bool := k.number == 19 && k.modifier == 1

def overlayKey (o : Overlay) (ms : Nat) (k : Key) : Overlay :=
  if k.event == 3 || k.event == 2 then o
  else if showRec o && matchesF8 k then { o with recording := false, mic := stop o.mic ms }
  else o

-- Successful login and immediate first-device selection. States are sampled after
-- pending promises drain, but before the simulated child process emits close.
structure Session where
  active : Option Overlay := none
  closing : Option Mic := none
  cached : Bool := false
  choices : Nat := 0
  presses : Nat := 0
  spawns : Nat := 0
  deriving DecidableEq

def start (s : Session) : Session :=
  if s.active.isSome then s
  else { s with active := some {}, cached := true, spawns := s.spawns + 1,
                choices := s.choices + (if s.cached then 0 else 1) }

-- tui.js:865–872 filters releases. InteractiveMode:1940–1951 matches the
-- shortcut on the editor path without forwarding the event to start().
def route (s : Session) (ms : Nat) (k : Key) : Session :=
  let s := if matchesF8 k && k.event == 1 then { s with presses := s.presses + 1 } else s
  if k.event == 3 then s else
  match s.active with
  | some o => { s with active := some (overlayKey o ms k) }
  | none => if matchesF8 k then start s else s

def feed (s : Session) (p : Packet) : Session :=
  { s with active := s.active.map fun o => { o with mic := receive o.mic p } }

-- Esc -> abort listeners stop and done(undefined) -> finally clears active.
def escape (s : Session) (ms : Nat) : Session :=
  match s.active with
  | none => s
  | some o => { s with active := none, closing := some (stop { o.mic with aborted := true } ms) }

def beforeRepeat := feed (route {} 0 press) [(14400, 257)]
def cancelled := escape (route beforeRepeat 600 autoRepeat) 610
def reopened := feed (route cancelled 640 autoRepeat) [(2400, 257)]

-- A repeat ignored before Esc opens another recorder after Esc. No second press.
theorem repeatReopens :
    beforeRepeat.presses = 1 ∧ (start beforeRepeat).spawns = 1 ∧
    route beforeRepeat 600 autoRepeat = beforeRepeat ∧
    cancelled.active = none ∧ cancelled.spawns = 1 ∧
    (cancelled.closing.map (fun m => (m.aborted, m.killAt))) = some (true, some 2610) ∧
    640 < 2610 ∧ reopened.closing = cancelled.closing ∧
    reopened.presses = 1 ∧ reopened.choices = 1 ∧ reopened.spawns = 2 ∧
    reopened.active.map showRec = some true := by
  decide +kernel

-- A read error starts stopping, but cannot advance the UI phase (index.ts:27–48).
def beforeError : Overlay := { mic := receive {} [(24000, 257)] }
def afterError := refresh { beforeError with mic := pipeError beforeError.mic 1000 }

theorem failedStillShowsRec :
    reachesUpload (overlayKey beforeError 1120 press).mic = true ∧
    afterError.mic.killAt = some 3000 ∧ 1120 < 3000 ∧
    afterError.mic.failed = true ∧ receive afterError.mic [(24000, 257)] = afterError.mic ∧
    showRec afterError = true ∧ transcribeHint afterError 36 = true ∧
    (overlayKey afterError 1120 press).recording = false ∧
    (overlayKey afterError 1120 press).mic = afterError.mic ∧
    accepted (overlayKey afterError 1120 press).mic 0 = false := by
  decide +kernel

-- recorder.ts:30–44: a RIFF size field must fit bytes + 36, not just bytes.
def fullChunks : Nat → Mic
  | 0 => {}
  | n+1 => receive (fullChunks n) [(32768, 257)]

theorem fullChunks_spec (n : Nat) :
    fullChunks (n+1) = { bytes := (n+1) * 65536, peak := 257, silent := false } := by
  induction n with
  | zero => rfl
  | succ n ih =>
    rw [fullChunks, ih, Nat.succ_mul (n+1) 65536]
    rfl

def finishLong (m : Mic) : Mic :=
  let o := refresh { mic := receive m [(32750, 257)] }
  (overlayKey o 120 press).mic

def sizeConflict (m : Mic) : Prop :=
  m.bytes = 4294967260 ∧ m.bytes + 36 < 2^53 ∧ accepted m 0 = true ∧
  fitsUInt32 m.bytes = true ∧ fitsUInt32 (m.bytes + 36) = false ∧
  fitsUInt32 (m.bytes - 2 + 36) = true ∧ reachesUpload m = false

theorem riffOverflow : sizeConflict (finishLong (fullChunks (65534+1))) := by
  rw [fullChunks_spec]
  unfold sizeConflict
  decide +kernel

-- 17 refreshes, each preceded by 120 ms of PCM. One zero sample ends each
-- interval. The split changes only the boundaries of stdout data events.
def whole : List Packet := [[(2879, 8224), (1, 0)]]
def splitFrame : List Packet := [[(2879, 8224)], [(1, 0)]]

def playFrame (o : Overlay) (packets : List Packet) :=
  refresh { o with mic := packets.foldl receive o.mic }

def play (packets : List Packet) : Overlay :=
  (List.replicate 17 packets).foldl playFrame {}

theorem packetizationChangesWarning :
    whole.flatten = splitFrame.flatten ∧ packetPeak whole.flatten > 0 ∧
    (play whole).mic.bytes = 97920 ∧ (play splitFrame).mic.bytes = 97920 ∧
    (play whole).mic.silent = false ∧ (play splitFrame).mic.silent = false ∧
    silentWarning (play whole) 36 11 = false ∧ silentWarning (play splitFrame) 36 11 = true ∧
    reachesUpload (overlayKey (play whole) 2040 press).mic = true ∧
    reachesUpload (overlayKey (play splitFrame) 2040 press).mic = true := by
  decide +kernel

end Verifier.CodexVoice

#print axioms Verifier.CodexVoice.repeatReopens
#print axioms Verifier.CodexVoice.failedStillShowsRec
#print axioms Verifier.CodexVoice.riffOverflow
#print axioms Verifier.CodexVoice.packetizationChangesWarning
