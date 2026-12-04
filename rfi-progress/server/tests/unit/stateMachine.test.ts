import { describe, expect, it } from 'vitest';
import { ACTIONS, ROLES, STATUSES, TRANSITIONS, assertTransition, availableActions } from '../../src/domain/stateMachine';

describe('RFI state machine', () => {
  it('allows exactly the listed path', () => {
    expect(assertTransition('DRAFT', 'submit', 'CONTRACTOR')).toBe('SUBMITTED');
    expect(assertTransition('SUBMITTED', 'schedule', 'ENGINEER')).toBe('SCHEDULED');
    expect(assertTransition('SCHEDULED', 'inspect', 'ENGINEER')).toBe('INSPECTED');
    expect(assertTransition('INSPECTED', 'approve', 'ENGINEER')).toBe('APPROVED');
    expect(assertTransition('INSPECTED', 'reject', 'ENGINEER')).toBe('REJECTED');
    expect(assertTransition('INSPECTED', 'partly_approve', 'ENGINEER')).toBe('PARTLY_APPROVED');
  });

  it('refuses skipping a step, with the reason', () => {
    expect(() => assertTransition('SUBMITTED', 'approve', 'ENGINEER')).toThrow(
      /Cannot approve an RFI that is Submitted. This is only possible when it is Inspected/,
    );
    expect(() => assertTransition('DRAFT', 'schedule', 'ENGINEER')).toThrow(/only possible when it is Submitted/);
  });

  it('refuses the wrong role, with the reason', () => {
    expect(() => assertTransition('INSPECTED', 'approve', 'CONTRACTOR')).toThrow(/Only a engineer can approve/);
    expect(() => assertTransition('DRAFT', 'submit', 'ENGINEER')).toThrow(/Only a contractor/);
    expect(() => assertTransition('INSPECTED', 'approve', 'PM')).toThrow();
    expect(() => assertTransition('INSPECTED', 'approve', 'ADMIN')).toThrow();
  });

  it('final states cannot move (except resubmitting a rejection)', () => {
    for (const a of ACTIONS) {
      for (const r of ROLES) {
        expect(() => assertTransition('APPROVED', a, r)).toThrow();
        expect(() => assertTransition('PARTLY_APPROVED', a, r)).toThrow();
      }
    }
    expect(assertTransition('REJECTED', 'resubmit', 'CONTRACTOR')).toBe('REJECTED');
  });

  it('exhaustively: every (status, action, role) is allowed only if it is in the table', () => {
    let allowed = 0;
    for (const s of STATUSES)
      for (const a of ACTIONS)
        for (const r of ROLES) {
          const t = TRANSITIONS[a];
          const ok = t.from === s && t.role === r;
          if (ok) {
            expect(() => assertTransition(s, a, r)).not.toThrow();
            allowed++;
          } else expect(() => assertTransition(s, a, r)).toThrow();
        }
    expect(allowed).toBe(7);
  });

  it('lists the buttons each role should see', () => {
    expect(availableActions('INSPECTED', 'ENGINEER')).toEqual(['approve', 'reject', 'partly_approve']);
    expect(availableActions('INSPECTED', 'CONTRACTOR')).toEqual([]);
    expect(availableActions('REJECTED', 'CONTRACTOR')).toEqual(['resubmit']);
  });
});
