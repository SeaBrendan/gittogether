# GitTogether: V2 features

Planned features for the next version. Nothing here is built yet.

## Planned

### 1. Export and import saved events and guest lists

Lets a planner hand guest lists and saved events to another planner outside the app, and bring them back in on any device.

**Export**
- In **Guest lists** or **Saved events**, select one or more items and tap **Export**.
- Creates a small file (e.g. `gittogether-christmas.json`).
  - **iPhone:** the Share sheet opens (Save to Files, WhatsApp, Mail, Messages).
  - **PC:** the file downloads.
- A saved event takes the guest lists it uses with it.

**Import**
- **Import** opens the device's file picker (Files on iPhone, file browser on PC).
- Shows a preview of what's in the file before anything is added.
- Imported items get new internal IDs, so nothing is overwritten silently. Saved events are re-linked to their imported guest lists.
- When a name clashes, choose **Replace mine** or **Keep both**.
- Saved through the existing server checks, so damaged or hand-edited files are rejected with a clear message.

**Notes**
- Needs a planner to import; guests can't use it.
- Any planner can import, so managers could pass lists to each other without the organiser. This gives no new access, but it is a sharing path outside the organiser's control.
- The file contains family names, including which people are children. Anyone who receives it can read them.
- iPhone: a file received in WhatsApp must be saved to Files before it can be imported.
- Alternative to consider: export as a block of text with **Copy**, imported by pasting into an **Import** box. No Files step, but long, ugly text in a chat.
- No server changes needed.

## Ideas raised, not decided

- **Co-managed saved guest lists and saved events.** Today each planner's saved items are their own; copies don't sync.
- **Turn off an event link.** Today an event link can't be switched off once shared.
- **Settings page.**
