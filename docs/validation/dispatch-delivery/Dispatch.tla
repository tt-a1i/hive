------------------------------ MODULE Dispatch ------------------------------
EXTENDS Naturals, Sequences

\* One existing, ordinary dispatch. At most two successful claims, at most
\* one process loss. slot 1 is a normal send or the first startup callback.
\* slot 2 is a startup callback. A queued retry can reuse slot 2 after loss.
CONSTANTS Mode, SplitClaim, EqualRecoveryTime
ASSUME /\ Mode \in {"all", "crash", "queued", "overlap"}
       /\ SplitClaim \in BOOLEAN /\ EqualRecoveryTime \in BOOLEAN

VARIABLES status, stamped, pc, life, claims, inRound, begins, writes,
          runWrites, closed, failed
v == <<status, stamped, pc, life, claims, inRound, begins, writes,
       runWrites, closed, failed>>
Slots == {1, 2}
Terminal == {"cancelled", "reported"}
Open == status \notin Terminal
Running == life # "down"

Init ==
  /\ status = "queued" /\ stamped = FALSE
  /\ pc = <<"ready", IF Mode = "crash" THEN "off" ELSE "ready">>
  /\ life = "original" /\ claims = 0 /\ inRound = 0
  /\ begins = 0 /\ writes = 0 /\ runWrites = 0
  /\ closed = [asStatus |-> "open", starts |-> 0, wins |-> 0]
  /\ failed = FALSE

\* dispatch-ledger-store.claimQueuedDispatch runs as one conditional UPDATE.
\* Only the negative control separates the read from an unconditional write.
ReadQueued(i) ==
  /\ SplitClaim /\ Running /\ status = "queued" /\ pc[i] = "ready"
  /\ pc' = [pc EXCEPT ![i] = "checked"]
  /\ UNCHANGED <<status, stamped, life, claims, inRound, begins, writes,
                 runWrites, closed, failed>>

Claim(i) ==
  /\ Running /\ Open /\ claims < 2
  /\ IF SplitClaim THEN pc[i] = "checked"
     ELSE pc[i] = "ready" /\ status = "queued"
  /\ pc' = [pc EXCEPT ![i] = "held"] /\ status' = "submitted"
  /\ claims' = claims + 1 /\ inRound' = inRound + 1
  /\ UNCHANGED <<stamped, life, begins, writes, runWrites, closed, failed>>

\* team-operations.replayQueuedDispatches can also run while the FIRST
\* write is pending in this same process, for createdAt < run.startedAt.
\* Repark and immediately reclaim in the same synchronous startup scan.
LiveRecovery ==
  /\ Mode \in {"all", "overlap"} /\ life = "original"
  /\ status = "submitted" /\ ~stamped /\ claims = 1
  /\ pc[2] = "ready" /\ pc[1] \in {"writing", "written"}
  /\ pc' = [pc EXCEPT ![2] = "held"]
  /\ claims' = claims + 1 /\ inRound' = 1
  /\ UNCHANGED <<status, stamped, life, begins, writes, runWrites, closed, failed>>

\* agent-stdin-dispatcher: serial writes. The final beforeWrite guard
\* checks submitted status, not the generation or delivered_at.
Begin(i) ==
  /\ Running /\ status = "submitted" /\ pc[i] = "held"
  /\ pc[3-i] # "writing"
  /\ pc' = [pc EXCEPT ![i] = "writing"] /\ begins' = begins + 1
  /\ UNCHANGED <<status, stamped, life, claims, inRound, writes,
                 runWrites, closed, failed>>

\* A complete input write can finish after cancellation. Reading the input
\* and performing an external side effect are deliberately NOT modeled.
Write(i) ==
  /\ Running /\ pc[i] = "writing"
  /\ pc' = [pc EXCEPT ![i] = "written"]
  /\ writes' = writes + 1 /\ runWrites' = runWrites + 1
  /\ UNCHANGED <<status, stamped, life, claims, inRound, begins, closed, failed>>

\* recordDispatchDelivery and markDelivered. Loss before commit and an
\* aborted SQLite update followed by loss have the same durable projection.
Confirm(i) ==
  /\ Running /\ pc[i] = "written"
  /\ pc' = [pc EXCEPT ![i] = "off"]
  /\ stamped' = (stamped \/ status = "submitted")
  /\ UNCHANGED <<status, life, claims, inRound, begins, writes, runWrites, closed, failed>>

\* One known pre-write failure (send InboxWriteError / replay inactive).
\* Non-retryable cancellation is covered by Close. A late failure can only
\* repark a still-submitted dispatch. No failure on the final retry.
FailBeforeWrite(i) ==
  /\ Running /\ life = "original" /\ pc[i] = "writing"
  /\ ~failed /\ claims = 1
  /\ pc' = [pc EXCEPT ![i] = "off"] /\ failed' = TRUE
  /\ IF status = "submitted"
        THEN /\ status' = "queued" /\ stamped' = FALSE /\ inRound' = 0
        ELSE UNCHANGED <<status, stamped, inRound>>
  /\ UNCHANGED <<life, claims, begins, writes, runWrites, closed>>

\* First successful terminal transition at the ledger, independent of PTY.
Close(s) ==
  /\ Running /\ Open
  /\ status' = s /\ closed' = [asStatus |-> s, starts |-> begins, wins |-> claims]
  /\ UNCHANGED <<pc, stamped, life, claims, inRound, begins, writes, runWrites, failed>>

\* Memory and pending callbacks are gone, SQLite survives. History variables
\* (writes, claims, closed...) belong only to the observer, not to Hive.
Crash ==
  /\ Mode \in {"all", "crash", "queued"} /\ life = "original" /\ claims < 2
  /\ life' = "down" /\ pc' = <<"off", "off">>
  /\ UNCHANGED <<status, stamped, claims, inRound, begins, writes, runWrites, closed, failed>>

\* User explicitly starts the worker. Earlier submitted rows only qualify
\* without a stamp. Equal-time queued rows qualify, submitted rows do not.
ManualStart ==
  /\ life = "down" /\ life' = "restarted" /\ runWrites' = 0
  /\ LET eligible == status = "queued" \/
                     (status = "submitted" /\ ~stamped /\ ~EqualRecoveryTime)
     IN /\ pc' = <<"off", IF eligible THEN "ready" ELSE "off">>
        /\ IF eligible THEN /\ status' = "queued" /\ inRound' = 0
                       ELSE UNCHANGED <<status, inRound>>
  /\ UNCHANGED <<stamped, claims, begins, writes, closed, failed>>

Drive == \/ LiveRecovery
         \/ \E i \in Slots: ReadQueued(i) \/ Claim(i) \/ Begin(i) \/ Write(i) \/ Confirm(i)
Next == \/ Drive \/ Crash \/ ManualStart
        \/ \E i \in Slots: FailBeforeWrite(i)
        \/ \E s \in Terminal: Close(s)

\* No fairness for manual restart, termination, or failures. A continuously
\* enabled delivery step eventually runs. Drive has no non-stuttering cycle.
Spec == Init /\ [][Next]_v /\ WF_v(Drive)

TypeOK ==
  /\ status \in Terminal \cup {"queued","submitted"} /\ stamped \in BOOLEAN
  /\ pc \in [Slots -> {"ready","checked","held","writing","written","off"}]
  /\ life \in {"original","down","restarted"} /\ failed \in BOOLEAN
  /\ claims \in 0..2 /\ inRound \in 0..claims /\ begins \in 0..claims
  /\ writes \in 0..begins /\ runWrites \in 0..writes
  /\ (stamped => writes > 0)
PerQueue == inRound <= 1
TerminalStable == closed.asStatus = "open" \/
  (status = closed.asStatus /\ begins = closed.starts /\ claims = closed.wins)
RecoveredProgress == (life = "restarted" /\ Open /\ ~stamped) ~> (stamped \/ ~Open)
\* With another attempt available, a pre-write failure need not wait for
\* a restart. If the process dies, RecoveredProgress applies after startup.
RetryProgress == (life = "original" /\ failed /\ status = "queued" /\
                  \E i \in Slots: pc[i] = "ready") ~> (stamped \/ ~Open \/ ~Running)
OncePerRun == runWrites <= 1
OnceEver == writes <= 1
=============================================================================
