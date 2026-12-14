# AA Ledger — Product and Technical Plan

**Version:** 1.0 · **Status:** Approved product design, ready for implementation · **Audience:** Product owner, engineering, and QA

The seven approved screens and their behavior are the release baseline. Sections 2–4 define the shared accounting and data rules; section 5 contains the screen specifications and wireframes; sections 6–9 cover operations and engineering; sections 10–11 define delivery order and acceptance checks. The proposed implementation stack and CSV encoding are engineering recommendations, not additional product approvals.

**Start here:** implement the two CSV examples in section 3 as a reference dataset. Reproduce both reports in section 4 before building the entry and settlement screens. No application or deployment is implied by this document.

## 1. Purpose and scope

AA Ledger is a private, single-owner web application for tracking shared expenses and repayments. The owner pays vendors, records who participated, and tracks how much each contact owes or has prepaid. Participants do not need accounts or access to the application.

**Record expenses by event. Settle balances by person.** A receipt belongs to one contact, never to a particular expense. A person can settle several outings with a single transfer. The system must not claim that any particular expense has been paid.

The first release covers:

- Recording, editing, deleting, and querying expenses and receipts; copying expenses only.
- Selecting contacts and assigning per-expense roles: owner, regular participant, or free guest.
- Full and partial collection, overpayments, and automatic use of credit.
- Per-person and all-contact reporting, including opening and closing balances for a date range.
- Append-only ledger import, CSV exports, validation, reload, and complete ZIP backup and recovery.
- A responsive WebUI protected by owner-only authentication for public internet deployment.

The application uses **CSV as its only persistent business data store**. It loads the complete files into memory at startup. There is no database, ORM, persistent query index, or external accounting service.

## 2. Accounting rules

### 2.1 Entries and roles

Each entry contains a calendar date, description, signed total amount, and an ordered list of participants. The amount determines the entry type.

| Entry | Amount | Participants | Effect |
|---|---:|---|---|
| Expense | Positive | One or more | Split the total among all listed participants. |
| Receipt | Negative | Exactly one ordinary contact | Reduce that person's net debt by the absolute amount. |
| Invalid | Zero | Any | Reject the entry. |

Roles apply to one expense, not permanently to a contact.

| Role | CSV representation | Counts in split | Adds to receivables | Adds to free amount |
|---|---|---|---|---|
| Owner | `本人` | Yes | No | No |
| Regular participant | `Alex` | Yes | Yes | No |
| Free guest | `Casey(free)` | Yes | No | Yes |

The owner is selected by default but may be removed. When absent, the owner still advances the money and pays for free guests, but has no personal share. The owner may be the only participant. A single regular participant without the owner represents a full advance on that person's behalf. Multiple guests and all-guest expenses are valid.

A participant may appear only once per expense, regardless of role. The owner cannot be marked as a guest. The same contact can be regular on one expense and treated on another.

### 2.2 Equal split and rounding

Use CNY for the first release. Store money in memory as integer fen, parse decimal text without floating-point rounding, and display two decimal places. Reject amounts or aggregates outside the exact supported integer range.

For an expense of `T` fen and `N` participants, including the owner if present and all guests:

1. Compute `base = floor(T / N)` and `remainder = T mod N`.
2. Give the first `remainder` participants `base + 1` fen each, and everyone else `base` fen.
3. Assign each share to personal spending, receivables, or free spending according to the participant's role.

For CNY 100.00 split in the order `本人,Alex,Blair(free)`, the owner consumes 33.34, Alex owes 33.33, and the owner treats Blair to 33.33. Reordering participants can change the split by one fen. Preserve order across editing, copying, loading, import, and export.

Every expense must satisfy:

`Expense total = owner personal share + regular shares + guest shares`

`Owner's own cost = owner personal share + guest shares`

The owner's own cost excludes recoverable advances. It is not the same as current cash outflow while debts remain unpaid.

### 2.3 Per-person balances

For each contact, let `A` be cumulative regular shares, `R` the absolute sum of receipts, and `G` cumulative guest shares. Compute the following up to the selected cutoff date.

| Metric | Calculation |
|---|---|
| Consumption | `A + G` |
| Amount charged | `A` |
| Cash received | `R` |
| Settled amount | `min(A, R)` |
| Net debt | `A - R` |
| Outstanding | `max(A - R, 0)` |
| Credit | `max(R - A, 0)` |
| Free amount | `G` |
| Participation count | Number of expenses involving the contact, including free participation |
| Last activity | Latest expense or receipt date involving the contact |

Cash received and settled amount differ when someone has prepaid. New charges use available credit automatically through the balance formula. Do not create synthetic payments or allocate receipts to expenses.

A contact with no entries has **No activity** status. Otherwise, positive net debt means **Outstanding**, zero means **Settled**, and negative means **In credit**. Only contacts with positive net debt have an active full-settlement action.

### 2.4 Full and partial collection

1. Open **Settle** from Settlement. A contact editor links to that contact in Settlement. Use the current full-ledger balance even when viewing historical activity. Label it explicitly.
2. Prefill the current outstanding amount, today's date, and a default receipt description. Allow the owner to change the date, description, and amount.
3. Accept a positive payment amount in the UI. Show the projected outstanding amount or credit. Require explicit confirmation if this creates or increases credit.
4. On confirmation, verify the balance and data revision again. Reject stale or duplicate submissions rather than recording an unintended second receipt.
5. Append one logical receipt with a negative amount and the single contact. Never edit prior expenses. Refresh balances only after the write succeeds.

**Record receipt** is also available for contacts with no debt, allowing deliberate prepayment. Correct an erroneous receipt by editing or deleting it. Returning money to a contact is not a regular expense and is outside the first-release format.

### 2.5 Long-term debt

Long-term debt is a **manual contact flag**, never a calculation based on age and never a property of an expense. Set it for a contact with outstanding debt to move that person out of Daily and into Long-term. Clearing it manually moves them back without changing money or history.

After a change to the ledger, clear a flagged contact's marker if their resulting net debt is zero or negative. Apply this to full and excess receipts, corrections, deletions, and committed imports. Persist the ledger and flag change together. A partial receipt leaving positive debt retains the flag. A later expense or removal of a receipt does **not** resurrect a cleared flag. Preview these changes before committing. A restore uses the saved pair, not flags from the previous installation.

Both lists use identical arithmetic. A person's current balance belongs to exactly one list. Global reporting, monthly ledger subtotals, and exports include both lists. The flag has no effect on picker order, pinning, or historical expense shares.

## 3. CSV data contract

### 3.1 `ledger.csv` — authoritative account history

No header. Each logical record has three fixed fields followed by one or more participant fields. The following example is also the reference dataset for the reports and acceptance checks below.

```csv
2026-06-01,Dinner,400.00,本人,Alex,Blair,Casey(free)
2026-06-02,Tea,90.00,本人,Alex,Blair
2026-06-03,"Karaoke, room fee",500.00,本人,Alex,Blair,Casey,Drew
2026-06-04,Bank transfer,-150.00,Alex
2026-06-05,Hotpot,240.00,本人,Alex(free),Blair
2026-06-06,Payment,-100.00,Blair
2026-06-07,Cinema tickets,120.00,Alex,Casey
2026-06-08,Payment,-80.00,Alex
2026-06-09,Advance payment,-125.00,Drew
```

| Position | Field | Rule |
|---|---|---|
| 1 | Date | A real calendar date in `YYYY-MM-DD` format, with no time or offset. |
| 2 | Description | Required nonblank text. Use CSV quoting for commas and double quotes. |
| 3 | Total | Nonzero signed decimal with at most two fractional digits, no currency symbol, grouping separator, or exponent. |
| 4 onward | Participants | One name per field, in split order. The exact suffix `(free)` marks a guest. |

Do not add IDs, timestamps, account balances, per-person shares, payment links, or settlement flags to the ledger. Repeated identical rows are permitted because two real events can have identical details.

### 3.2 `contacts.csv` — authoritative address book

Use one seven-column CSV for groups, contacts, and aliases. Distinct row kinds preserve empty groups and multiple aliases without a third file or a nested list delimiter. This example belongs to the ledger above.

```csv
kind,name,group,alias,pin_order,long_term_debt,archived
group,Friends,,,,,
group,Colleagues,,,,,
group,Travel,,,,,
contact,Alex,Friends,,2,false,false
alias,Alex,,Lex,,,
alias,Alex,,"A, Jr.",,,
contact,Blair,Colleagues,,1,false,false
contact,Casey,Friends,,,true,false
alias,Casey,,KC,,,
contact,Drew,,,,false,false
contact,Erin,Travel,,,false,true
group,Family,,,,,
```

| Kind | Meaning of `name` | Other fields and ordering |
|---|---|---|
| `group` | Unique group name | All other fields empty. Relative order of group rows is the display order. Keep empty groups such as `Family`. |
| `contact` | Unique canonical ledger name | `group` references a group or is empty for Ungrouped. `alias` is empty. `pin_order` is blank or a unique positive integer, lowest first across groups. Both flags are required lowercase booleans. |
| `alias` | Existing canonical contact name | `alias` holds one nonblank search name. All other fields empty. Allow multiple rows per contact; reject duplicate pairs. |

- Validate references against the complete file, not only preceding rows. Ungrouped is a virtual final section, not a required group row. The presence of a pin rank is the star; there is no separate favorite flag or notes field.
- Normalize identity by trimming outer whitespace, preserving case and internal characters, and comparing the result exactly. Search matching is broader than identity matching. Distinguish real people with stable names such as `Alex-Work` and `Alex-College`. Never use an alias as a ledger key.
- Reserve `本人` for the owner and `(free)` for the role suffix. Reject blank names, owner-as-guest, repeated suffixes, and duplicate identities within an entry. The owner is not a contact.
- Discover contacts present only in the ledger at startup. Default to ungrouped, unpinned, active, no aliases, and no long-term flag. Include these contacts in the next address-book save. Never discard financial history due to missing metadata.
- In the example, Blair ranks before Alex in the pinned picker despite Friends being listed before Colleagues. Casey belongs to Long-term, Drew is ungrouped, and Erin is archived. Validate both CSVs together before publication, including consistency of a long-term flag with outstanding debt. Report inconsistent external data for correction rather than silently rewriting it.

### 3.3 Shared parsing and validation

Use UTF-8, accept an optional BOM, and support LF and CRLF input. Use a CSV parser and serializer rather than splitting strings on commas. Quote fields and escape embedded double quotes according to CSV rules. Write canonical decimal amounts with two fractional digits.

Startup, manual reload, import preview, and backup restoration must use the same ledger parser and business validation. With `csv-parse`, use array mode with `columns: false` and `relax_column_count: true` for the ledger. Short receipt rows and long expense rows are both valid. Never map ledger records to a fixed list of columns, which could discard participants.

After parsing, ignore blank records and trailing empty fields, but reject an empty field between participants. Require all three fixed fields and at least one participant. Validate the sign, role, count, and uniqueness rules for each entry. A negative amount must have exactly one ordinary contact, never `本人` or a guest.

Parse `contacts.csv` separately with its exact header, strict column counts, unique names, and valid boolean values. Report the file, record location, field, and reason for any error. Do not silently skip malformed financial records.

## 4. Reporting and reconciliation

### 4.1 Settlement and all-time totals

Show current outstanding, cumulative cash received, settled amount, cumulative free amount, credit, and the number of contacts with outstanding debt. Also expose gross spending, total charges, owner personal spending, and the owner's own cost in reporting. Rank debtors by largest outstanding amount first.

**Sum contact-level balances, not net balances across people.** A debt of 100 from Alex and a credit of 50 for Blair must appear as 100 outstanding and 50 credit, not 50 outstanding.

Expected all-time result for the ledger in section 3.1, in CNY:

| Contact | Charged | Received | Settled | Outstanding | Credit | Free |
|---|---:|---:|---:|---:|---:|---:|
| Alex | 290.00 | 230.00 | 230.00 | 60.00 | 0.00 | 80.00 |
| Blair | 310.00 | 100.00 | 100.00 | 210.00 | 0.00 | 0.00 |
| Casey | 160.00 | 0.00 | 0.00 | 160.00 | 0.00 | 100.00 |
| Drew | 100.00 | 125.00 | 100.00 | 0.00 | 25.00 | 0.00 |
| **Total** | **860.00** | **455.00** | **430.00** | **430.00** | **25.00** | **180.00** |

Gross spending is 1,350.00. The owner's personal share is 310.00 and the owner's own cost is 490.00. Three people owe money. Drew's unused credit is not a payment against anyone else's debt.

With the sample contacts, Daily has 270.00 outstanding and 25.00 credit; Long-term has 160.00 outstanding. The global outstanding is 430.00. Erin has no activity and contributes no monetary rows.

### 4.2 Date ranges

Support today, this week, this month, last month, this quarter, this year, all dates, and custom inclusive start and end dates. Use the configured ledger time zone to determine today. Compare stored calendar dates directly. Reject an end date before the start date.

The entry list shows only matching rows. A financial statement must also include earlier history in its opening balance, even if the earlier entries are not visible in the filtered list.

- **Opening net debt:** all charges minus receipts strictly before the start date. Negative means opening credit.
- **Period charges, receipts, and free amounts:** events dated within the selected range.
- **Closing net debt:** opening net debt plus period charges minus period receipts. Free shares never increase debt.
- **Closing outstanding and credit:** split each contact's closing net debt into its positive and negative parts before summing.
- **Settled to date:** cumulative settled amount through the end date. If showing settlement movement, subtract the cumulative settled amount before the start date. Do not label period cash receipts as settlement of period expenses.

Reference statement for **2026-06-04 through 2026-06-09**, inclusive:

| Contact | Opening net debt | Charges | Receipts | Free | Closing outstanding | Closing credit |
|---|---:|---:|---:|---:|---:|---:|
| Alex | 230.00 | 60.00 | 230.00 | 80.00 | 60.00 | 0.00 |
| Blair | 230.00 | 80.00 | 100.00 | 0.00 | 210.00 | 0.00 |
| Casey | 100.00 | 60.00 | 0.00 | 0.00 | 160.00 | 0.00 |
| Drew | 100.00 | 0.00 | 125.00 | 0.00 | 0.00 | 25.00 |
| **Total** | **660.00** | **200.00** | **455.00** | **80.00** | **430.00** | **25.00** |

The closing net debt reconciles in two ways: `660 + 200 - 455 = 405` and `430 - 25 = 405`.

### 4.3 History and charts

Order the personal statement by date, breaking ties by source record order. Start the running balance at the opening net debt. Show each date, description, regular share, receipt, free share, and resulting balance. Recalculate after backdated entries and edits. Archived contacts remain in financial reports.

In Settlement's period report, provide monthly trends for expenses, receipts, and free amounts; rankings for outstanding amounts, free amounts, and participation counts; and a breakdown of owner personal spending versus free spending. Charts and tables must use the same calculations and date boundaries.

### 4.4 Ledger month headers

Monthly **Charged / Received / Free** are flows, not current balances. Sum regular shares, absolute receipts, and free shares respectively. Exclude owner shares. Never subtract last month's outstanding or cap receipts at this month's charges. A month with no receipts still shows zero received.

| June 2026 selection | Entries | Charged | Received | Free |
|---|---:|---:|---:|---:|
| All | 9 | 860.00 | 455.00 | 180.00 |
| Alex only | 7 | 290.00 | 230.00 | 80.00 |
| Expenses containing a free guest | 2 | 280.00 | 0.00 | 180.00 |
| Alex as a free guest | 1 | 0.00 | 0.00 | 80.00 |

With filters, label these figures **Filtered subtotal**. For a selected contact, include only that person's shares and receipts from matching entries, while preserving the full row in the list and export. A text search alone filters records, not the accounting scope of a record.

## 5. WebUI and workflows

### 5.0 Navigation and display conventions

The interface uses Simplified Chinese. The English wireframes below illustrate placement and behavior; the quoted labels are the UI vocabulary. The seven screens share a responsive layout, visible selected states, keyboard controls, and text labels that do not depend on color alone.

| Screen | Mobile entry | Desktop layout |
|---|---|---|
| Token login | Before authentication or on expiry | Centered card |
| Record `记账` | First bottom tab and default landing screen | Form on the left, participant grid on the right |
| Ledger `账目` | Second tab; tap a row to edit | Monthly list and editor side by side |
| Contacts `联系人` | Third tab; tap a name to edit | Directory and editor side by side |
| Settlement `结算` | Fourth tab; name opens personal activity | Contact list and statement side by side |
| Data `数据管理` | `更多` → Data | Top navigation, file tools and full-width previews |
| Settings `设置` | `更多` → Settings | Top navigation, category rail and settings panel |

There is no separate dashboard, entry-detail screen, or top-level reporting page. Use `姓名(free)` everywhere a free guest is identified, `免费` for the metric, `已收` for actual cash received, `已结` for settled amounts, `待收` for outstanding debt, and `预存` for credit. Show receipts as positive values labeled `收` in the UI, retaining negative CSV values. Preserve selection and scroll position on return from an editor.

### 5.1 Token login

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 248" font-family="sans-serif" font-size="14" fill="currentColor">
<g fill="none" stroke="var(--border)"><rect x="2" y="2" width="382" height="243" rx="16"/><rect x="22" y="72" width="342" height="40" rx="8"/><rect x="23" y="129" width="16" height="16" rx="3"/><rect x="416" y="2" width="382" height="243" rx="16"/><rect x="436" y="72" width="342" height="40" rx="8"/></g>
<g font-weight="bold" font-size="18"><text x="22" y="32">AA Ledger · Sign in</text><text x="436" y="32">Session expired</text></g>
<text x="22" y="59">Access Token</text><text x="36" y="97" fill="var(--muted)">Enter or paste Token</text><text x="306" y="97" fill="var(--accent)">Paste</text>
<text x="48" y="143">This browser session only</text><text x="22" y="168" fill="var(--muted)">Otherwise: 30 days</text>
<text x="436" y="59">Sign in again to resume your draft.</text><text x="451" y="98">••••••••••••</text><text x="721" y="98" fill="var(--accent)">Show</text><text x="436" y="142" fill="var(--muted)">Draft stays in this tab only.</text>
<g fill="var(--accent)" fill-opacity=".13"><rect x="22" y="180" width="342" height="37" rx="8"/><rect x="436" y="180" width="342" height="37" rx="8"/></g>
<g text-anchor="middle" fill="var(--accent)" font-weight="bold"><text x="193" y="204">Sign in</text><text x="607" y="204">Sign in again</text></g><text x="193" y="236" text-anchor="middle">Cannot find your Token?</text>
</svg>
```

- A valid session bypasses login. Otherwise show a single masked Token field, no username, registration, or **Remember Token**. Accept Enter or the primary button. Disable empty and in-flight submissions.
- An empty field offers **Paste** only on explicit user action. Preserve native paste if clipboard access is unavailable. A populated field offers show/hide. Offer **This browser session only** alongside the configured lifetime (default 30 days).
- First login opens Record. On expiry, lock the screen immediately, hide private content, and keep the unfinished draft only in the current tab's memory. After successful verification return to the same screen and recheck its revision. Do not auto-submit or silently overwrite a newer version. Closing or refreshing discards the draft. Explicit logout clears it and returns to a fresh login.
- Distinguish invalid Token, rate-limit countdown, and connection failure. **Cannot find your Token?** points to the owner's password manager or administrator reset procedure. There is no public reset or existing Token reveal.

### 5.2 Record — the home screen

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 274" font-family="sans-serif" font-size="14" fill="currentColor">
<g fill="none" stroke="var(--border)"><rect x="2" y="2" width="796" height="270" rx="14"/><path d="M299 2V272M20 112H279M20 155H279"/><rect x="318" y="53" width="339" height="38" rx="8"/><rect x="667" y="53" width="111" height="38" rx="8"/><rect x="318" y="173" width="146" height="53" rx="9"/></g>
<text x="20" y="32" font-size="17" font-weight="bold">New expense</text><text x="20" y="82" font-size="28" font-weight="bold">¥240.00</text><text x="20" y="137">Hotpot</text><text x="279" y="137" text-anchor="end">2026-06-05</text>
<text x="20" y="182">Due 80.00 · Owner 160.00</text><text x="20" y="205">Includes 80.00 free</text><rect x="20" y="219" width="259" height="38" rx="8" fill="var(--accent)" opacity=".15"/><text x="149" y="243" text-anchor="middle" font-weight="bold">Save expense</text>
<text x="318" y="32" font-weight="bold">Participants · 3</text><text x="778" y="32" text-anchor="end" fill="var(--accent)">Record receipt</text><text x="330" y="77" fill="var(--muted)">Search or type a new name</text><text x="722" y="77" text-anchor="middle">+ Add</text>
<g fill="var(--warning)" stroke="var(--warning)" fill-opacity=".15"><rect x="318" y="107" width="146" height="53" rx="9"/><rect x="475" y="107" width="146" height="53" rx="9"/></g><rect x="632" y="107" width="146" height="53" rx="9" stroke="var(--accent)" fill="var(--accent)" fill-opacity=".14"/>
<g text-anchor="middle"><text x="391" y="128">Owner</text><text x="391" y="150">In · 80.00</text><text x="548" y="128">Blair</text><text x="548" y="150">AA · 80.00</text><text x="705" y="128">Alex(free)</text><text x="705" y="150">Free · 80.00</text><text x="391" y="205">Casey</text></g>
<text x="318" y="253" fill="var(--muted)">Tap to cycle roles · Show exact split</text>
</svg>
```

- Start with today's ledger date and the owner selected. Enter total, description, and date. Switch to the receipt form without selecting any expense. On mobile keep the grid inline, with search above it and totals and Save reachable at the bottom. Use three columns when space allows and two on narrower screens, subject to the browser preference.
- Ordinary contact taps cycle **unselected → participating (yellow) → free (blue) → unselected**. The owner stays first and toggles only between participating and unselected. A role change does not move the card. A guest displays the literal `(free)` suffix. Counts distinguish all participants, paid shares including the owner, and free guests.
- Build the picker once per draft: owner → manually ranked pins → participants in the most recent expense → participants in the preceding rolling month → remaining contacts by pinyin initial. Use expense dates and source order, not receipts. Include free guests; deduplicate by earliest tier. Hide archived contacts from new selections. Do not use the directory's group order for this grid.
- Search by canonical name, alias, or pinyin initials. Filtering never clears selected people. **+ Add** uses the trimmed text immediately as a yellow participant and clears the search. Reuse a matching person, prompt for alias matches, and do not create duplicates. A genuinely new person is saved only with the expense; canceling creates no contact.
- Show count, actual shares, chargeable total, free amount, and owner cost as inputs change. For a new manual selection use stable picker order, not search-result order. **Reuse last participants** and **Copy expense** preserve roles and recorded order. In an edit preserve existing relative order and append newly selected people; role changes alone never reassign a remainder. Display the exact split before saving and allow deliberate reordering in the split preview.
- **Save** persists a single entry. **Save and add another** opens a fresh draft after success. A copied expense starts an unsaved draft dated today. Never copy a receipt.

### 5.3 Ledger — browse, edit, and delete

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 254" font-family="sans-serif" font-size="14" fill="currentColor">
<g fill="none" stroke="var(--border)"><rect x="2" y="2" width="796" height="250" rx="14"/><path d="M466 2V252M18 142H449M18 188H449M485 144H778"/><rect x="485" y="201" width="110" height="35" rx="8" stroke="var(--error)"/></g>
<text x="18" y="29" font-weight="bold">Ledger · All history</text><text x="449" y="29" text-anchor="end" fill="var(--accent)">Filter · Collapse all · Export</text>
<rect x="15" y="44" width="436" height="51" rx="8" fill="var(--accent)" opacity=".09"/><text x="26" y="65" font-weight="bold">− June 2026 · 9 entries</text><text x="26" y="85">Charged 860.00   /   Received 455.00   /   Free 180.00</text>
<text x="23" y="124">09   Advance payment · Drew</text><text x="440" y="124" text-anchor="end" fill="var(--success)">Received 125.00</text><text x="23" y="171">08   Payment · Alex</text><text x="440" y="171" text-anchor="end" fill="var(--success)">Received 80.00</text><text x="23" y="218" fill="var(--muted)">7 more entries below</text>
<text x="485" y="30" font-weight="bold">Edit receipt</text><text x="485" y="65">Payer</text><text x="774" y="65" text-anchor="end">Alex</text><text x="485" y="95">Payment</text><text x="774" y="95" text-anchor="end">2026-06-08</text><text x="485" y="127" font-size="20" font-weight="bold">¥80.00</text>
<text x="485" y="173">Editing the original, not adding a row</text><text x="540" y="224" text-anchor="middle" fill="var(--error)">Delete</text><rect x="606" y="201" width="170" height="35" rx="8" fill="var(--accent)" opacity=".13"/><text x="691" y="224" text-anchor="middle">Save changes</text>
</svg>
```

- Open all history, newest date first. Group by calendar month, then day. Expand only the latest nonempty month initially. Allow independent expansion of multiple months and expand/collapse all. Keep counts and the three section 4.4 totals visible when collapsed.
- Group same-day entries under a single date. Show description, signed meaning, full amount, participant summary, and per-person amount for an equal split. For uneven shares show the variation rather than a false uniform amount. Preserve the free indicator in long lists. A receipt shows the payer and positive amount received.
- Quick filters: all, expenses, receipts, and expenses containing a free guest. Combine date range, text, contact, free role for the chosen contact, and minimum/maximum amount. Amount filters use the full expense or absolute receipt, not a share. Export complete matching records in source order. Keep long-term contacts in scope.
- Tap a row to open the existing expense or receipt form in **Edit** mode; do not open a read-only detail first. Desktop keeps the list beside the form. Save edits the original record. Expense edits expose **Copy as new**. Retain date, participants, roles, and order on opening, including historical archived participants.
- **Delete** opens a confirmation with the saved entry and affected current balances before and after removal. Ignore unsaved form changes when deleting. Preview material balance changes for edits as well. Cancel returns without writing. Recompute affected months and histories, then restore filters, expansion state, and scroll position. Never assign a paid/unpaid status to an expense.

### 5.4 Contacts — groups, identity, and search

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 280" font-family="sans-serif" font-size="14" fill="currentColor">
<g fill="none" stroke="var(--border)"><rect x="2" y="2" width="796" height="276" rx="14"/><path d="M361 2V278M19 77H343M382 84H778M382 166H778M382 212H778"/><rect x="382" y="114" width="79" height="35" rx="8"/><rect x="472" y="114" width="207" height="35" rx="8"/></g>
<text x="19" y="31" font-size="17" font-weight="bold">Contacts</text><text x="344" y="31" text-anchor="end" fill="var(--accent)">Groups · + New</text><text x="19" y="61">All / Pinned / Long-term / Archived</text>
<g fill="var(--muted)"><text x="19" y="102">Friends</text><text x="19" y="199">Colleagues</text></g><text x="29" y="131">Alex</text><text x="29" y="165">Casey</text><text x="108" y="165" fill="var(--warning)">Long-term</text><text x="29" y="231">Blair</text><g font-size="20" text-anchor="end"><text x="333" y="131" fill="var(--warning)">★</text><text x="333" y="165">☆</text><text x="333" y="231" fill="var(--warning)">★</text></g>
<text x="382" y="31" font-weight="bold">Edit contact</text><text x="778" y="31" text-anchor="end" fill="var(--accent)">Save</text><text x="382" y="65">Casey</text><text x="778" y="65" text-anchor="end">Friends</text><text x="382" y="105">Search aliases</text><text x="398" y="137">KC ×</text><text x="486" y="137" fill="var(--muted)">Enter another alias</text><text x="778" y="137" text-anchor="end" fill="var(--accent)">+ Add</text>
<text x="382" y="194">Pinned: off</text><text x="778" y="194" text-anchor="end">Long-term: on</text><text x="382" y="235">Due 160.00   /   Settled 0.00   /   Free 100.00</text><text x="382" y="261" fill="var(--accent)">Ledger · Settlement · Archive</text>
</svg>
```

- The directory has **All / Pinned / Long-term / Archived** tabs. Show only name, star, and long-term marker in each row. No separate notes, inline group, alias, amount, or owner row. Tap the star to toggle it; tap the name to edit directly.
- **All** groups contacts under collapsible group headers with counts. Manual group order comes first; Ungrouped is always last. Within a group, pinned contacts lead in their relative pin order, then other names by pinyin. Never duplicate pinned contacts in a separate section of All.
- **Manage groups:** create, rename, drag to order, or remove. Removing a group moves its members to Ungrouped without deleting contacts. **Pinned:** drag handles support a separate global order across groups. That order drives the expense picker. Pinning and long-term debt are independent.
- Only the name is required for creation. Edit group, multiple removable aliases, pin, and debt flag. Show outstanding or credit, settled, and free amounts with links to the filtered Ledger and the correct Settlement tab. Use the same contact and flag in both editors.
- Match names, aliases, and pinyin initials in Contacts, Record, Ledger filters, and Settlement. Show canonical names only in results. For ambiguous matches show all candidates and require a choice. Do not infer identity from similarity. On a duplicate name offer to open the existing contact.
- Preview the affected entry count before renaming. Back up and update canonical references in both files, including alias rows, receipts, and `(free)` fields. Preserve amounts and split order. Editing metadata alone never rewrites the ledger.
- Only a contact without history may be deleted. Archive and restore everyone else. Hide archived contacts from ordinary new selection, but keep their history and any outstanding balance collectible in Settlement.

### 5.5 Settlement — collect by person

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 267" font-family="sans-serif" font-size="14" fill="currentColor">
<g fill="none" stroke="var(--border)"><rect x="2" y="2" width="796" height="263" rx="14"/><path d="M426 2V265M19 79H406M19 145H406M19 199H406M446 80H777M446 151H777"/></g>
<text x="19" y="32" font-size="17" font-weight="bold">Settlement</text><text x="406" y="32" text-anchor="end" fill="var(--accent)">Period report</text><text x="19" y="63" font-weight="bold" fill="var(--accent)">Daily · 3</text><text x="194" y="63">Long-term · 1</text>
<text x="19" y="105" font-weight="bold">Due 270.00</text><text x="406" y="105" text-anchor="end">Settled 430.00 · Credit 25.00</text><text x="19" y="132">Outstanding 2    /    Settled    /    Credit    /    All</text>
<text x="19" y="177">Blair</text><text x="19" y="232">Alex</text><g text-anchor="end"><text x="198" y="177">210.00</text><text x="198" y="232">60.00</text><g fill="var(--accent)"><text x="334" y="177">Receive</text><text x="406" y="177">Settle</text><text x="334" y="232">Receive</text><text x="406" y="232">Settle</text></g></g>
<text x="446" y="32" font-weight="bold">Receive · Blair</text><text x="446" y="61">Current due 210.00</text><text x="777" y="61" text-anchor="end" fill="var(--accent)">Fill full amount</text><text x="446" y="111" font-size="21" font-weight="bold">¥100.00</text><text x="446" y="136">Transfer · 2026-06-10</text><text x="446" y="183">After receipt</text><text x="777" y="183" text-anchor="end" font-weight="bold">Due 110.00</text><rect x="446" y="204" width="331" height="42" rx="9" fill="var(--accent)" opacity=".14"/><text x="612" y="230" text-anchor="middle" font-weight="bold">Confirm receipt of 100.00</text>
</svg>
```

- First choose **Daily / Long-term**, then filter by **Outstanding / Settled / Credit / All**. Mobile opens Outstanding; desktop opens All. Search within the active group. Show group-specific due, settled, credit, and counts. Each row shows canonical name, current balance, cumulative settled and free amounts. The period report combines both groups.
- Keep **Receive** and **Settle** separate. **Settle** opens a full-amount confirmation with a shortcut to change date or amount. **Receive** accepts a positive amount, date, and description, with **Fill full amount** and a before/after preview. No invoice selector. A credit-producing amount needs an explicit **Confirm and prepay** step.
- On success refresh both group totals and lists. A partially paid person stays outstanding. A fully paid person leaves Outstanding. Previously long-term people move to Daily after full settlement or overpayment. People with no debt can receive a prepayment but have no **Settle** action.
- Select a name for running activity and the shared long-term switch. On desktop show the statement beside the list. The statement's date filter never changes the current balance used for collection. Open **Period report** for section 4 reconciliation, charts, and report export.

### 5.6 Data management — exchange and recovery

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 271" font-family="sans-serif" font-size="14" fill="currentColor">
<g fill="none" stroke="var(--border)"><rect x="2" y="2" width="796" height="267" rx="14"/><path d="M318 2V269M19 81H299M19 174H299M338 85H778M338 176H778"/></g>
<text x="19" y="31" font-size="17" font-weight="bold">Data management</text><text x="19" y="61" fill="var(--success)">Synced · 9 entries · 5 contacts</text><text x="19" y="109">ledger.csv</text><text x="19" y="137">contacts.csv</text><g text-anchor="end" fill="var(--accent)"><text x="299" y="109">Download</text><text x="299" y="137">Download</text></g><text x="19" y="161" fill="var(--accent)">Import ledger · Download ZIP</text>
<text x="19" y="199">Backup history · Restore ZIP</text><text x="19" y="229">Validate files · Reload</text>
<text x="338" y="31" font-weight="bold">Append preview</text><text x="778" y="31" text-anchor="end">Upload CSV / Paste text</text><text x="338" y="64">12 entries · 11 valid, including 2 possible duplicates</text>
<text x="338" y="111" fill="var(--error)">Row 4: two payers</text><text x="778" y="111" text-anchor="end" fill="var(--accent)">Edit draft row</text><text x="338" y="139">Rows 7 and 10: duplicates</text><text x="778" y="139" text-anchor="end" fill="var(--accent)">Keep / Skip each</text><text x="338" y="162">New contacts · Projected balances</text><text x="338" y="202" fill="var(--muted)">Resolve all issues to enable confirmation.</text><rect x="338" y="215" width="440" height="36" rx="8" fill="var(--muted)" opacity=".12"/><text x="558" y="239" text-anchor="middle" fill="var(--muted)">Confirm append</text>
</svg>
```

- Show synchronization state, last save, counts, and latest successful backup. Offer unfiltered downloads of each CSV, **Import ledger**, **Download complete backup**, server snapshot history, local ZIP restore, validation, and manual reload.
- The import screen accepts a headerless CSV upload or pasted text. Offer a format example and template. **Append is the only import action.** No replace option, advanced override, or standalone address-book import. The only WebUI operation that replaces the dataset is complete ZIP restoration.
- Preview issues before writing. Show row numbers, counts, actual cash and expense totals, proposed contacts, and balance changes. Keep the submit action disabled until all errors and choices are resolved. Section 7 defines import and recovery semantics.
- If disk data changes, replace the synced status with a warning, pause writes, and offer validation and a reload comparison. Show stale state and file/row diagnostics on failure. Do not save the previous in-memory version over external changes.

### 5.7 Settings — access, appearance, and backups

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 241" font-family="sans-serif" font-size="14" fill="currentColor">
<g fill="none" stroke="var(--border)"><rect x="2" y="2" width="796" height="237" rx="14"/><path d="M215 2V239M233 65H779M233 112H779M233 159H779"/></g>
<text x="18" y="34" font-weight="bold" font-size="18">Settings</text><rect x="12" y="55" width="191" height="37" rx="8" fill="var(--accent)" opacity=".12"/><text x="22" y="79" fill="var(--accent)">Access and security</text><text x="22" y="122">Appearance and entry</text><text x="22" y="164">Automatic backups</text><text x="22" y="215" fill="var(--error)">Sign out here</text>
<text x="233" y="40">Access Token</text><text x="233" y="94">Session lifetime</text><text x="233" y="142">Signed-in devices</text><text x="233" y="189">This browser · current</text><text x="233" y="217">Other browser · last active 09:42</text>
<g text-anchor="end"><text x="778" y="40" fill="var(--accent)">Verify and rotate</text><text x="778" y="94">1 day   /   7 days   /   30 days</text><text x="778" y="142" fill="var(--accent)">Sign out other sessions</text><text x="778" y="217" fill="var(--error)">Revoke</text></g>
</svg>
```

| Scope | Controls and default behavior |
|---|---|
| Access and security | Verify and rotate the Token; view current and other sessions; revoke one, all others, or sign out here. Default lifetime **30 days**, alternatives **1 or 7 days**. Temporary login is selected at sign-in. |
| This browser | Follow system theme by default, or force light/dark. Choose automatic, two-column, or three-column participant layout. Preview changes without changing split order. |
| Shared ledger | Default time zone `Asia/Shanghai`. Use it for today's date, relative ranges, and the daily snapshot boundary on every device. Do not rewrite historical calendar dates. |
| Server backup policy | Daily snapshot enabled by default; configurable retention, initially 30 days. Show last successful backup and link to Data. Required pre-operation backups cannot be disabled. |

Keep browser preferences separate from shared server settings. No UI switch disables authentication, changes the split algorithm, or overrides long-term clearing. Backup restoration does not revert credentials, session policy, time zone, or browser preferences.

## 6. Runtime and persistence

### 6.1 Deployment boundary

```mermaid
flowchart TD
    A[Mobile or desktop browser] -->|HTTPS| B[Reverse proxy]
    B --> C[Single application process]
    C --> D[Authenticated API]
    C --> E[WebUI assets]
    D --> F[In-memory ledger and contacts]
    F --> G[Balances and reporting]
    F --> H[Serialized CSV writer]
    H --> I[ledger.csv]
    H --> J[contacts.csv]
    H --> K[Backups and recovery]
```

Run one application process with exclusive write ownership of a local persistent data directory. Do not run multiple workers, replicas, or independent writers against the same files. Use an exclusive instance lock. Keep all data, backups, recovery files, and logs outside the static web root.

```text
data/
├── ledger.csv
├── contacts.csv
├── backups/
│   ├── 2026-06-01.zip
│   └── 2026-06-02.zip
└── logs/
    └── application.log
```

The two CSV files are sufficient to restore business data. `ledger.csv` alone restores every transaction, participant name, and financial balance, but not standalone contacts or address-book metadata. Authentication configuration is separate from the business backup.

### 6.2 Startup and reload

1. Acquire exclusive ownership and check for an interrupted multi-file operation before opening the ledger.
2. Initialize an empty ledger and address book only on an explicitly new installation. Do not silently replace an unexpectedly missing ledger on an existing installation.
3. Load both files fully and validate them using section 3.3. Discover names missing from the address book. If only the address book is missing, report the metadata loss and offer recovery or reconstruction from the ledger.
4. Build the ordered entry list, contact lookup, per-person history, balances, and global totals. Record source file fingerprints and a fresh dataset revision.
5. Publish the complete snapshot for normal use. On failure, block writes and expose authenticated diagnostics and recovery controls. Never publish a partially parsed ledger.

Manual reload follows the same process. On a failed reload, keep the last valid snapshot visibly marked as stale and do not overwrite the external files. A successful reload invalidates stale editing forms and import previews.

### 6.3 In-memory model

| Structure | Purpose |
|---|---|
| `LedgerEntry[]` | All parsed entries in original file order, including exactly ordered participants. |
| `Map<string, Contact>` | Address-book lookup by canonical name. |
| Ordered groups, pin ranks, and search index | Preserve independent display orders; map alias and pinyin matches to sets of canonical contacts, not a single guessed identity. |
| `Map<string, PersonStats>` | Current per-person amounts and activity. |
| `Map<string, LedgerEntry[]>` | References to each person's entries, ordered for statements. |
| `GlobalStats` | Dashboard totals computed from entries and individual balances. |
| `revision` | Snapshot identity used to reject stale writes and duplicate submissions. |

Temporary row identifiers are scoped to a runtime snapshot and never written to CSV. Identical rows must remain separately editable. Use a new revision after each successful change, restart, or reload. Keep lookup structures in memory only. No ordinary search or report should require a disk read.

### 6.4 Write consistency and recovery

For the first release, rewrite each changed CSV as a complete file rather than appending in place. Adding one expense or receipt is logically one new row. A complete replacement simplifies handling edits, deletes, and interrupted writes at the cost of work proportional to file size.

1. Serialize mutations under one write lock. Recheck the submitted revision, current balance if applicable, and on-disk source fingerprints. Reject changes to stale data. Prevent repeated submission of the same operation.
2. Validate the proposed change and prepare the next snapshot without modifying the live one. Create any required backup before replacing data.
3. Write a temporary file in the destination directory, flush it to disk, and replace the destination atomically using the platform's supported operation. Preserve required durability guarantees on the deployment filesystem.
4. Publish the new snapshot and revision only after successful persistence. Confirm success to the browser, then release the lock. Do not rely on an interval or graceful shutdown to save changes.
5. If a write fails before replacement, retain the old state. If the committed disk state is uncertain, stop further writes and reload or recover before serving a new balance. Never report a failed write as a successful payment.

**Two-file changes:** separate file replacements are not one atomic operation. Apply the same transaction to inline contact creation with an expense, automatic long-term clearing after a receipt or correction, contact renames, imports changing contacts, and full restores. Stage both files, retain the old pair, and write a durable recovery marker before replacing either file. Mark the pair committed only after both replacements succeed. On interruption, restore the previous pair if uncommitted, or validate the committed pair before clearing recovery artifacts. Never expose mixed versions to readers.

**External edits:** the supported workflow is to pause application writes or stop the service, edit the CSV, then validate and reload. Detect unexpected external changes before overwriting files and ask the owner to reload. Do not attempt automatic merges or rely on fingerprint checks to make simultaneous external editing safe.

## 7. Import, export, and backups

### 7.1 Batch import

Accept a CSV upload or pasted CSV text. Apply the same parsing, amount, participant, and role rules as startup. Limit upload size, row count, and field sizes before processing.

```mermaid
flowchart LR
    A[Upload or paste] --> B[Parse and validate]
    B --> C[Preview contacts and balance changes]
    C --> D{Confirm}
    D -->|Cancel| E[Keep current data]
    D -->|Import| F[Recheck revision and back up]
    F --> G[Persist complete batch]
    G --> H[Publish refreshed balances]
```

The preview shows counts and totals by entry type, new contacts, possible duplicates, errors with record locations, and projected balance changes. A matching row is a warning, not proof of a duplicate. Let the owner keep or exclude flagged rows explicitly. Never silently deduplicate, reorder participants, or partially apply an invalid batch.

1. **Resolve issues.** Identify duplicates against both saved entries and earlier rows in this batch. Compare parsed dates, descriptions, signed totals, and ordered canonical participant roles. A valid duplicate still counts as valid. Edit erroneous rows in the draft only. Require a keep/skip decision for every potential duplicate.
2. **Resolve identities.** Match canonical names first. For alias matches require an explicit selection of the canonical name. Confirm new names. Recheck participant uniqueness and duplicate entries after mapping. Preserve suffixes and order.
3. **Recalculate.** Revalidate any edited draft and recompute the accepted counts, sums, contacts, balance deltas, and long-term flag changes. Show an empty result if all rows were skipped; do not write an empty batch.
4. **Append.** Back up, then add confirmed records in their original order following existing rows. Commit all affected files together. Neither CSV upload nor pasted text can overwrite the ledger or independently replace contacts.

Bind the preview to the ledger revision and proposed changes. If the data changes before confirmation, require a new preview. A canceled, invalid, or stale import must not change either file.

### 7.2 Exports

| Export | Contents and intended use |
|---|---|
| Original ledger | The complete unmodified `ledger.csv`, suitable for reimport. |
| Date range | Matching complete ledger rows in source order. Not a full backup. |
| Contact history | Complete original rows involving one contact, including other participants needed to reproduce shares. |
| Reconciliation report | Human-readable columns for opening balances, charges, receipts, settled amounts, free amounts, outstanding, and credit. Not a ledger import. |
| Address book | `contacts.csv`, including empty groups, group order, aliases, pin order, long-term debt, and archive status. Download only; restore as part of the complete ZIP. |
| Complete backup | A ZIP containing both CSV files from the same committed revision, without tokens or sessions. |

Clearly label raw exports versus spreadsheet-oriented reports. Preserve raw values in the reimportable ledger. Protect spreadsheet-oriented reports against formula interpretation of user-supplied text. Warn that a contact-history export includes other people's names and is intended for the owner.

### 7.3 Backup policy

- When daily backups are enabled, take a snapshot before the first business change of each local ledger day. No writes means no daily snapshot. Retain 30 days by default. Apply daily retention only to daily copies.
- Always back up before batch import, bulk deletion, contact rename, and complete restore. Keep these and manual snapshots separate from the daily rotation. Use distinct filenames for multiple snapshots on the same day.
- **Download complete backup** streams both files from one committed revision. **Back up now** creates a server-side snapshot. Show its timestamp, reason, and counts of entries, contacts, and groups. Offer download and restore preview.
- If a required backup fails, cancel the operation. An off-host copy protects against loss of the server volume.

### 7.4 Complete restoration

Use the same restoration workflow for server snapshots and local ZIP uploads. Accept exactly `ledger.csv` and `contacts.csv` at the archive root. Reject unexpected paths, duplicate members, and invalid or oversized contents before making any change. Parse and check both files together. Compare current and proposed entry, contact, and group counts and balances. Require an explicit replacement acknowledgment and confirmation tied to the preview revision.

Back up the current pair before replacing it through section 6.4. Reload all indexes and invalidate old edits and previews. Preserve the snapshot's empty groups, independent orders, canonical names, aliases, flags, and financial history. A restore must not create accounts, change the Token verifier, or copy sessions. A rejected archive or failed pre-restore backup leaves both current files untouched.

## 8. Public deployment and authentication

The only user is the owner. Do not implement sign-up, participant accounts, shared public statements, or role administration. Exposing the application to the internet must not expose the ledger files.

### 8.1 Login and session lifecycle

Use a high-entropy owner access token as a login credential over HTTPS. Store only a secure verifier in protected server configuration. Do not put tokens in query strings, source code, browser local storage, exports, or logs. Do not enable unauthenticated access when configuration is missing.

On successful login, issue an opaque, expiring server-side session using an `HttpOnly`, `Secure`, `SameSite=Strict` cookie. Keep sessions in memory; a restart signs the owner out without affecting business data. Standard sessions use the selected 1-, 7-, or 30-day lifetime. Temporary sessions omit persistent cookie expiry and remain subject to server expiration. Browser session restoration can retain session cookies; provide explicit logout rather than relying on closing a window.

In Settings, identify the current session, browser/device label, last activity, and remaining lifetime. Different browsers may represent separate sessions on one device. Revoking a session ends access for that session, not the validity of the underlying Token. Notify locked clients on their next authenticated interaction and require reauthentication. Never display session credentials.

### 8.2 Token provisioning and rotation

Provision the first verifier privately during deployment. An administrator can reset it out of band if the owner loses the Token. Keep writable configuration for the verifier and shared settings outside both CSV files, the business backup, and the static web root. Persist verifier changes across restarts.

1. Require the current Token again before starting rotation. Never show the existing Token.
2. Generate a new high-entropy candidate, make it available to copy and reveal only during this flow, and require acknowledgment that it has been saved. Keep the old verifier active until confirmation. Do not persist candidate plaintext.
3. Canceling or abandoning the flow leaves existing access unchanged. On confirmation durably replace the verifier and invalidate **all** sessions, including the initiating browser. Sign in again with the new Token. If the update fails, do not claim success or strand the owner without the previous login.

### 8.3 Operational controls

- Terminate HTTPS at Caddy or Nginx. Expose only the reverse proxy; keep the application on a private interface and serve the UI and API from the same origin.
- Authenticate all business APIs, downloads, backups, import previews, diagnostics, and settings. Protect state-changing operations against cross-site requests and accidental repeat submissions.
- Rate-limit login attempts and apply request limits. Validate uploads and restored archive contents before committing changes. Restrict restoration to the expected business files.
- Prevent caching of private responses. Keep financial data and credentials out of application logs. Record important operations, outcomes, and error locations without logging raw ledger contents.
- Restrict data-directory permissions to the service account. Mount it on durable local storage and verify that the filesystem supports the chosen replacement and recovery strategy.

## 9. Recommended implementation stack

These are implementation proposals, not dependencies of the CSV format.

| Layer | Recommendation |
|---|---|
| Frontend | Vue 3, TypeScript, Quasar, Pinia |
| Backend | Node.js, TypeScript, Fastify, TypeBox |
| CSV | `csv-parse` and `csv-stringify` |
| Financial calculations | Integer fen, ordered arrays, and maps in memory |
| Charts | Apache ECharts |
| Hosting | Docker Compose with one application instance, persistent local volume, and Caddy |

The backend can serve built web assets directly. No database process, connection pool, schema migration, or persisted cache is required. The main constraints are memory proportional to the ledger and participant history, full-file writes, and a single writer. Review measured startup and save times before adding optimization or changing the storage model.

## 10. Delivery plan

Build in dependency order. Start with the reference dataset, not visual placeholders. The acceptance IDs below are release checks; they are not a claim of implemented behavior.

| Phase | Deliverables | Exit condition |
|---|---|---|
| 1. Accounting core | Ordered CSV parsing, integer splits, individual net balances, monthly and range calculations. | Section 4 reconciles exactly, including all filtered examples. A01–A10, A19. |
| 2. Persistence | Two-file validation and publication, startup, revision checks, recovery, backup primitives. | Failed writes cannot publish mixed data; a valid pair rebuilds state. A12, A14–A16, A24, A29. |
| 3. Protected shell | Owner provisioning, sessions, login/lock, shared settings, navigation, browser preferences. | Direct access requires authentication; rotation and expiry work. A17, A30–A33. |
| 4. Daily workflows | Record, Ledger, Contacts, Settlement, personal history and period reports on phone and desktop. | The reference workflow works from entry to collection and correction. A05–A09, A13, A18–A26. |
| 5. Data operations | Import preview, exports, validation/reload, snapshot history, restore preview, retention controls. | A round trip preserves both data and identity. A10–A12, A15, A27–A29, A34. |
| 6. Public deployment | Same-origin HTTPS, durable volume, access checks, restart and recovery drills. | All acceptance checks pass on the intended deployment before real financial data is exposed. |

**Implementation boundaries:** share one domain calculator and validation contract between interactive saves, previews, file loading, and reporting. The server owns final validation, data revisions, all file writes, and authoritative balances. The browser owns transient form state, selection, navigation, and presentation. Do not build a second persistent ledger in the browser.

**First end-to-end scenario:** load section 3, record a 60.00 receipt for Alex and check that only one negative row is added. Settle Casey for 160.00 and verify the long-term flag clears. Daily outstanding is now 210.00, Long-term is zero, Drew still has 25.00 credit, and global cash received is 675.00. Restart, authenticate, and compare balances. Restore the original ZIP and recover the original Casey flag and 430.00 global outstanding.

## 11. Acceptance criteria

These are planned checks for implementation, not claims that a deployed system has passed them.

| ID | Scenario | Expected result |
|---|---|---|
| A01 | Load section 3.1 with variable-length rows, a quoted comma, receipts, and guest suffixes. | All nine entries load intact; both tables in section 4 match exactly. |
| A02 | Split 100.00 among three participants; change their order. | Shares are 33.34, 33.33, 33.33 in the new order. No money is created or lost. |
| A03 | Split 0.01 among three participants. | The first receives a one-fen share; the others receive zero. The expense remains valid. |
| A04 | Remove the owner, record an owner-only expense, and record an all-guest expense. | The owner consumes only when listed. Guest shares always count as free amounts, never personal debt. |
| A05 | Charge a contact 300.00 across multiple expenses, collect 100.00, then settle. | Outstanding becomes 200.00 and then zero. Two negative entries are added; no expenses change. |
| A06 | Receive 350.00 against 300.00, then add 70.00 in charges. | Credit becomes 50.00, then outstanding becomes 20.00. No synthetic receipt appears. |
| A07 | One contact owes 100.00 and another has 50.00 credit. | Global outstanding is 100.00 and credit is 50.00, shown separately. |
| A08 | Receive money in a later month, filter a single day, and settle from a historical view. | Opening debt carries forward, both date boundaries are inclusive, and settlement uses the current balance. |
| A09 | Edit, delete, or backdate an earlier expense or receipt; include multiple entries on one day. | Recomputed histories and totals match source order within each date, including any resulting credit. |
| A10 | Import a zero amount, invalid date, duplicate participant, empty middle field, or multi-person or guest receipt. | Identify each invalid record; do not persist any part of an invalid batch. |
| A11 | Import identical legitimate rows and a previously unknown name. | Warn about duplicates without silently dropping them. Allow the new contact to be confirmed and selected later. |
| A12 | Export and append the ledger into an empty ledger; separately restore the full ZIP on a clean installation. | Dates, descriptions, amounts, participant order, roles, and statistics match. Only full restore also preserves contact metadata. |
| A13 | Rename or archive a contact used in receipts, regular shares, and guest entries. | Rename preserves history and roles; archiving hides the contact from normal selection but not reports. |
| A14 | Submit the same settlement from two tabs or confirm a stale import preview. | At most one intended receipt is committed. Stale requests require refreshed data. |
| A15 | Interrupt a write or two-file rename, fail a backup, or introduce malformed external edits. | No mixed or partial dataset becomes available for normal writes. Recovery retains a complete valid version. |
| A16 | Restart the service with no persisted indexes. | All balances and histories rebuild from CSV. Prior in-memory sessions are no longer valid. |
| A17 | Request ledger data, exports, or backups without a valid session, or after logout or token rotation. | Access is denied. Raw files cannot be fetched through the static web server. |
| A18 | Complete the daily workflow on desktop and mobile. | Contact selection, role switching, preview, saving, querying, and settlement work entirely through the WebUI. |
| A19 | Open all history, expand two months, then filter by Alex and by free role. | Initially only the latest nonempty month is expanded. Daily grouping and section 4.4 subtotals are correct even when collapsed. Export retains full rows. |
| A20 | Toggle a contact three times and the owner twice, search, then clear the search. | Ordinary roles cycle through yellow, blue `(free)`, and off; the owner has no free state. The grid does not jump and hidden selections persist. |
| A21 | Rank pins across two groups, record a receipt, and edit a previous uneven split. | Owner leads the grid, then pins, last expense, recent month, others. Receipts do not change recency. Reordering pins does not change saved shares. |
| A22 | Search via aliases and pinyin, including a shared alias, then add a new name and cancel. | Only canonical choices display; ambiguity requires selection. Canceling creates no contact. Saving a fresh name creates it once. |
| A23 | Move, rename, and remove groups; archive and restore a contact. | Group order and cross-group pin order are independent. Removing a group preserves its members. Archived debt remains collectible. |
| A24 | Collect 60.00 from Casey, then collect the remaining 100.00 or overpay. | Partial debt remains Long-term. Zero or credit returns Casey to Daily. A future charge does not restore the marker. Both files agree after restart. |
| A25 | Edit a receipt from Ledger, cancel, then delete the saved receipt for Blair. | No detail detour or receipt copy. Delete preview uses saved data, showing 210.00 to 310.00. No unrelated expenses change. |
| A26 | Switch between mobile and desktop Settlement, filter the statement, and open the global report. | Mobile defaults to Outstanding; desktop to All. Group lists do not overlap. Global outstanding includes both, and collection uses current debt. |
| A27 | Paste a batch with an alias, two duplicates, and an invalid row. | No overwrite path. Require explicit identity and duplicate choices, fix the draft, recalculate and append once. No partial commit. |
| A28 | Restore a complete ZIP, then try a missing or duplicate member or a stale preview. | Valid restore preserves empty groups, alias rows, pin ranks, flags, and balances. Invalid or stale restore changes neither CSV nor credentials. |
| A29 | Change CSV files externally; attempt a write, validation, and reload. | Writes pause. Errors identify record locations. Only a complete valid reload replaces the live snapshot and invalidates older edits. |
| A30 | Sign in normally and temporarily; test invalid input, throttling, and network failure. | Default 30 days, configurable to 1 or 7. Temporary cookie is nonpersistent. Messages are distinct; no raw Token is stored by the app. |
| A31 | Expire an editing session, reauthenticate, then repeat with refresh or explicit logout. | Locked content is hidden. Only same-tab reauthentication resumes an in-memory draft after revision checks. Refresh and logout discard it. |
| A32 | Revoke another session; begin, cancel, then complete Token rotation. | Revocation spares the current session. Cancel preserves old access. Committing invalidates the old Token and every session. After restart only the new Token can create a fresh session. |
| A33 | Use different themes and column counts on two devices; change shared time zone. | Browser preferences stay local. Both devices use the ledger date boundary. Historical dates and participant order remain unchanged. |
| A34 | Compare a no-write day, multiple same-day writes, and an import with daily snapshots off. | No redundant daily copies. Mandatory snapshots still run. If a required snapshot fails, the operation is canceled. |

## 12. Future options and non-goals

Possible later features include reusable expense templates, payment reminder text, privacy-filtered statement images, an installable PWA, and scheduled off-host backups. Unequal shares, refunds of credit, and additional currencies require an explicit revision of the accounting and file formats. They must not be encoded through ambiguous descriptions or overloaded receipt signs.

The first release intentionally excludes multiple owners, participant logins, invoice-level payment matching, automatic merging of externally edited files, and multi-instance writes. The ledger remains readable and portable without the application.
