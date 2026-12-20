# TODO LIST

Reading this as: on mobile the API-spend control should be hidden everywhere except inside the chat sheet — no clarifying needed, that's clear.

- [x] **[MEDIUM]** Keep focus mode review notices until dismissed — Completed: 2026-12-20
  - Type: feature
  - Description: In focus mode the "Ready for review" notice fades out on its own after 4s, so a run that finishes while you look away is missed. Make notices sticky: in `showReviewNotice` remove the `scheduleReview(..., REVIEW_NOTICE_MS)` auto-dismiss, drop the `REVIEW_NOTICE_MS` export, and remove the `.focusReviewNoticeBar` countdown element with its CSS rule and keyframes. A notice leaves only via its × (clicking the card body does nothing) or when focus mode exits, which still clears the stack. Replace the `REVIEW_NOTICE_MAX` drop-the-oldest branch with an overflow row: keep every notice in the stack, show only the newest 3, hide the older ones, and mount one `.focusReviewMore` row above them reading "+N more waiting" with a "Dismiss all" button that clears every notice. When a visible notice is dismissed, the next older one surfaces and the count updates; the row disappears at 3 or fewer. The row uses `display: flex`, so give it an explicit `[hidden]` guard. Replacing an existing notice for the same todo stays as is. Update the header comment in `focusMode.js` and the CSS comment that mention the ~4s lifetime. In `focusReviewNotice.test.js`, replace the auto-dismiss test with one asserting a notice is still present after 60s, and add tests for five flips (3 visible, "+2 more waiting"), surfacing after a ×, and Dismiss all. At 1300x900 with focus mode open and five todos flipped to Review, the lower-right shows the overflow row above three full cards with no countdown underline, all inside the viewport.
  - File: `toDoList_main/src/focusMode.js`, `toDoList_main/src/style.css`, `toDoList_main/tests/focusReviewNotice.test.js`
  - Verify: 1300x900 → /
  <!-- id: fcc1dfb8-c30f-4612-bfc4-9536a6352691 -->
