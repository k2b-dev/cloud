/**
 * Whether an action changes who can see or change something: one entry for every action of every built-in application.
 *
 * The question: is there a person, a group, a service account or a visitor without an account who can see or change
 * something afterwards and could not before, or the other way round, because of a grant, an assignment, a place with
 * other readers, or a public link? New content at a place that others already read does not count, deleting does not
 * count, and restoring to the old place does not count.
 *
 * - `always`: every call does. The policy is `{ ask: "changes_access" }`.
 * - `sometimes`: it depends on the call. The `review()` names `changes_access` before every other reason.
 * - `never`: no call does.
 *
 * Do not answer from the name. Read what the action writes and who reads that afterwards. A state counts as well: if an
 * action resumes, publishes, archives or ends something, look whether a page, a form, a feed or a link then answers
 * somebody or no longer does. The rule stands in
 * apps/cloud/docs/docs/en/platform/capabilities.md, section "Say when an Action changes access".
 */
export type AccessAnswer = "always" | "sometimes" | "never";
export type AccessEntry = {
  answer: AccessAnswer;
  /** For a person who does not know the code. */
  why: string;
  /** What is missing until the application says it to Cloud. Only the actions in `MAY_BE_OPEN` can have it. */
  open?: string;
};

const always = (why: string): AccessEntry => ({ answer: "always", why });
const sometimes = (why: string): AccessEntry => ({ answer: "sometimes", why });
const never = (why: string): AccessEntry => ({ answer: "never", why });
const open = (missing: string, entry: AccessEntry): AccessEntry => ({ ...entry, open: missing });

const FILES = "Files does not say it yet.";
const MAIL = "The question names another reason first and does not find everybody who gains access.";
const NO_CHANGE = "The policy says that access changes, but the decision gives nothing and takes nothing. The rule has to say if it stays.";

export const ACTIONS: Readonly<Record<string, AccessEntry>> = {
  // Chat: the conversation decides who reads what is in it.
  "chat.discussion.post": never("Starts a discussion in a conversation that its members read already."),
  "chat.message.delete": never("Deletes a message."),
  "chat.message.edit": never("Changes the text of a message for the same members."),
  "chat.message.post": never("Writes a new message to the members of the conversation. A mention lets nobody in."),
  "chat.notifications.set": never("Changes only what the person is notified about."),
  "chat.thread.follow": never("Changes only which threads the person follows."),

  // Contacts: the book decides who sees a contact.
  "contacts.contact.create": never("Adds a new contact to a book that its readers see already."),
  "contacts.contact.delete": never("Deletes a contact."),
  "contacts.contact.move": sometimes("Moves the contact to a book that other people can read."),
  "contacts.contact.update": never("Changes a contact, which stays in its book."),
  "contacts.favorite.set": never("Changes only the favorites of the person."),
  "contacts.note.create": never("Adds a note for those who read the contact already."),
  "contacts.tag.change": never("Changes tags for the readers of the same book."),

  // Core: chats belong to one person, and a Skill has grants of its own.
  "core.ai.chat.create": never("Starts a new chat that only its owner sees."),
  "core.ai.chat.send": never("Writes into a chat that only its owner sees."),
  "core.ai.skill.access.change": always("Gives somebody access to a Skill, changes it or takes it away."),
  "core.ai.skill.create": never("Creates a Skill that only its owner can use at first."),
  "core.ai.skill.delete": never("Deletes a Skill."),
  "core.ai.skill.enabled.set": never("Turns a Skill on or off for the person alone."),
  "core.ai.skill.reference.remove": never("Removes a file of a Skill for the people who have the Skill."),
  "core.ai.skill.reference.set": never("Changes a file of a Skill for the people who have the Skill already."),
  "core.ai.skill.references.set": never("Changes files of a Skill for the people who have the Skill already."),
  "core.ai.skill.update": never("Changes the text of a Skill for the people who have the Skill already."),

  // Code: an approved version may do what it asks for.
  "core.code.chat_binding.set": never("Chooses which own chat the Code of a person writes to."),
  "core.code.event.catchup": never("Runs approved Code for older events, with the rights that it has."),
  "core.code.event.catchup.cancel": never("Stops a catch-up."),
  "core.code.event.catchup.resume": never("Continues a catch-up with the same rights."),
  "core.code.event.redeliver": never("Runs approved Code again for one event, with the rights that it has."),
  "core.code.owner.project.install": never("Saves a first version. It gets no rights before somebody gives and approves them."),
  "core.code.pause": never("Stops the automations. The pages stay open to the same people."),
  "core.code.policy.update": always("Changes which rights Code gets without an administrator, and stops Code that may no longer run."),
  "core.code.resume": sometimes("Opens the pages again if the pause had closed them. Only a manual pause leaves them open."),
  "core.code.run": never("Runs approved Code once with the rights that it has."),
  "core.code.secret.delete": never("Deletes a secret of the Code."),
  "core.code.secret.set": never("Stores a secret that nobody can read back."),
  "core.code.version.approve": always("Gives the Code the rights that this version asks for."),
  "core.code.version.reject": open(NO_CHANGE, never("Refuses a version that has no rights yet. The running version keeps its own.")),
  "core.code.version.request_changes": open(
    NO_CHANGE,
    never("Sends a version back that has no rights yet. The running version keeps its own."),
  ),
  "core.code.version.revoke": always("Takes the approved rights away from the Code for good."),
  "core.code.version.submit": never("Saves a version for approval. The running version and its rights stay."),

  // Files: the place decides who reads an entry, and a public link or a grant on a folder follows the path.
  "filesv2.content.create": open(FILES, sometimes("Puts a new file into a folder that is shared publicly.")),
  "filesv2.entry.copy": open(FILES, sometimes("Puts a copy into a folder that is shared publicly.")),
  "filesv2.entry.move": open(FILES, sometimes("Moves the entry to a place with other readers, or ends its public link.")),
  "filesv2.entry.rename": open(FILES, sometimes("Ends a public link or a grant, because both follow the name.")),
  "filesv2.entry.trash": never("Deletes an entry. That its public link ends belongs to deleting."),
  "filesv2.file.save.v1": open(FILES, sometimes("Puts a file into a folder that is shared publicly.")),
  "filesv2.folder.create": open(FILES, sometimes("Puts a new folder into one that is shared publicly.")),
  "filesv2.provider.save": open(FILES, sometimes("Puts a file from another application into a folder that is shared publicly.")),
  "filesv2.trash.restore": open(
    FILES,
    sometimes("Restores to another place with other readers, or into a folder that is shared publicly."),
  ),

  "gateway-ops.app-status.forget": never("Removes an application that is gone from the overview for administrators."),

  // Grids: the base decides who reads a record and its files.
  "grids.file.upload": never("Adds a file to a base that its readers see already."),
  "grids.record.create": never("Adds a record to a table that its readers see already."),
  "grids.record.finalize": never("Locks a record. The same people read it."),
  "grids.record.update": never("Changes a record for the readers of the same base."),

  // Mail: the mailbox decides, and for people who reach only assigned conversations the assignment does.
  "mail.conversation.assign": open(
    MAIL,
    sometimes("Assigns the conversation to somebody who sees only what is assigned to them, or takes it away."),
  ),
  "mail.conversation.assign.batch": open(
    MAIL,
    sometimes("Assigns conversations to somebody who sees only what is assigned to them, or takes them away."),
  ),
  "mail.conversation.comment.delete": never("Deletes an own comment."),
  "mail.conversation.comment.update": never("Changes an own comment for the same readers."),
  "mail.conversation.keep": never("Protects a conversation from being deleted."),
  "mail.conversation.keep.release": never("Allows that a conversation is deleted again."),
  "mail.conversation.mark": never("Marks messages as read, unread or flagged."),
  "mail.conversation.move": never("Moves mail to another folder of the same mailbox. Folders have the readers of the mailbox."),
  "mail.conversation.note.create": never("Adds a note for those who read the conversation already."),
  "mail.conversation.reference.ensure": never("Gives the conversation a number."),
  "mail.conversation.reminder.cancel": never("Changes only a reminder of the person."),
  "mail.conversation.reminder.set": never("Changes only a reminder of the person."),
  "mail.conversation.snooze": never("Changes when a conversation shows up again."),
  "mail.conversation.status.set": never("Changes the status. Who is assigned stays."),
  "mail.conversation.status.set.batch": never("Changes the status. Who is assigned stays."),
  "mail.conversation.status.update": never("Marks a conversation as done or open. Who is assigned stays."),
  "mail.conversation.status.update.batch": never("Marks conversations as done or open. Who is assigned stays."),
  "mail.conversation.tag.update": never("Changes tags for the readers of the same mailbox."),
  "mail.delivery.cancel": never("Stops a message that has not left yet."),
  "mail.draft.attachment.add": never("Adds a file to a draft that others may read already."),
  "mail.draft.attachment.import.v1": never("Adds a file to a draft that others may read already."),
  "mail.draft.attachment.remove": never("Removes a file from a draft."),
  "mail.draft.consolidation.acknowledge": never("Hides a notice about merged drafts."),
  "mail.draft.create": never("Writes a new draft into a mailbox that its readers see already."),
  "mail.draft.discard": never("Deletes a draft."),
  "mail.draft.intent": never("Changes a draft to a reply, a reply to all or a forward. It stays where it is."),
  "mail.draft.patch": never("Changes a draft for the same readers."),
  "mail.draft.send": never("Sends an email. That has a reason of its own."),
  "mail.draft.update": never("Changes a draft for the same readers."),
  "mail.folder.display.set": never("Changes where the mail of a folder is shown. Everybody can still open the folder and find its mail."),
  "mail.mailbox.tag.create": never("Creates a tag in a mailbox."),
  "mail.mailbox.tag.delete": never("Deletes a tag."),
  "mail.mailbox.tag.update": never("Changes the name or the color of a tag."),
  "mail.mailing-list.unsubscribe": never("Tells the sender of a mailing list to stop. That has a reason of its own."),
  "mail.message-draft.create": never("Writes a new draft into a mailbox that its readers see already."),
  "mail.message.archive": never("Moves a message to the archive of the same mailbox."),
  "mail.message.forward": never("Writes a new draft into the same mailbox. Nothing is sent."),
  "mail.message.reply": never("Writes a new draft into the same mailbox. Nothing is sent."),

  // Notebooks: the notebook decides who reads its notes.
  "notebooks.annotation.accept": never("Takes a suggestion into the text for the same readers."),
  "notebooks.annotation.create": never("Adds a comment or a suggestion for the readers of the notebook."),
  "notebooks.annotation.delete": never("Deletes a comment or a suggestion."),
  "notebooks.annotation.edit": never("Changes a comment or a suggestion for the same readers."),
  "notebooks.annotation.reject": never("Refuses a suggestion."),
  "notebooks.annotation.reply": never("Adds an answer for the readers of the notebook."),
  "notebooks.annotation.resolve": never("Marks a comment as done."),
  "notebooks.annotation.restore": never("Opens a comment again at its old place."),
  "notebooks.annotation.undo-accept": never("Takes a suggestion out of the text again."),
  "notebooks.comment.create": never("Adds a comment for the readers of the notebook."),
  "notebooks.comment.delete": never("Deletes a comment."),
  "notebooks.comment.update": never("Changes a comment for the same readers."),
  "notebooks.note.create": never("Adds a note to a notebook that its readers see already."),
  "notebooks.note.edit": never("Changes a note for the same readers."),
  "notebooks.note.move": never("Moves a note inside its notebook, where all notes have the same readers."),

  // Pulse: the base decides who reads its data.
  "pulse.alert.delete": never("Deletes an alert."),
  "pulse.alert.save": never("Creates or changes an alert of a base for the same people."),
  "pulse.base.clear_data": never("Deletes the data of a base."),
  "pulse.base.create": never("Creates an empty base that only its owner sees."),
  "pulse.base.delete": never("Deletes a base."),
  "pulse.ingest.write": never("Adds data to a base that its readers see already."),
  "pulse.source.create": never("Adds a source of data to a base. The readers of the base stay the same."),
  "pulse.source.update": never("Changes a source of data. The readers of the base stay the same."),

  // Spaces: the Space decides who reads its items.
  "spaces.calendar-invitation.import": never("Adds an event to a Space that its readers see already."),
  "spaces.calendar-invitation.response.commit": never("Notes the own answer to an invitation."),
  "spaces.comment.create": never("Adds a comment for the readers of the Space."),
  "spaces.comment.delete": never("Deletes a comment."),
  "spaces.comment.update": never("Changes a comment for the same readers."),
  "spaces.event.create": never("Adds an event to a Space that its readers see already."),
  "spaces.event.invitation.commit": never("Notes that an invitation was sent."),
  "spaces.event.invitation.prepare": never("Prepares an invitation. Nothing is sent."),
  "spaces.event.update": never("Changes an event, which stays in its Space."),
  "spaces.item.delete": never("Deletes a task or an event."),
  "spaces.item.reference.add": never("Links something from another application. Who may not open it there cannot open it here either."),
  "spaces.item.reference.remove": never("Removes a link. The linked thing keeps its readers."),
  "spaces.item.tags.set": never("Changes tags for the readers of the same Space."),
  "spaces.reaction.add": never("Adds a reaction for the readers of the Space."),
  "spaces.reaction.remove": never("Removes an own reaction."),
  "spaces.task.blocker.add": never("Notes that a task of the same Space waits for another one."),
  "spaces.task.blocker.remove": never("Removes the note that a task waits for another one."),
  "spaces.task.checklist.create": never("Adds a step to a task for the same readers."),
  "spaces.task.checklist.delete": never("Deletes a step of a task."),
  "spaces.task.checklist.update": never("Changes a step of a task for the same readers."),
  "spaces.task.claim": never("Assigns a task to oneself. Only somebody with access to the Space can do that."),
  "spaces.task.create": never("Adds a task to a Space. Only people with access to the Space can be assigned."),
  "spaces.task.progress": never("Changes the progress of a task."),
  "spaces.task.release": never("Gives a task back. Everybody in the Space can still read it."),
  "spaces.task.set-completed": never("Marks a task as done or open."),
  "spaces.task.update": never("Changes a task in its Space. Only people with access to the Space can be assigned."),
  "spaces.template.create": never("Adds a template for the readers of the Space."),
  "spaces.template.delete": never("Deletes a template."),
  "spaces.template.update": never("Changes a template for the same readers."),

  // Venue: the venue decides who reads its shifts.
  "venue.assignment.cancel": never("Takes the person out of a shift. Access to the venue stays."),
  "venue.assignment.signup": never("Puts the person into a shift. That needs access to the venue already."),
  "venue.assignment.signup_free": never("Puts the person into an open shift. That needs access to the venue already."),

  "weather.location.create": never("Saves a place that only the person sees."),
  "weather.location.delete": never("Deletes an own place."),

  // The application in tests/fixtures/example-app: the bed decides which helpers see a plant.
  "example-app.bed.share": always("Lets a helper look after a bed, who then sees its plants."),
  "example-app.door.open": never("Opens the door. Nobody sees more in the application."),
  "example-app.helper.invite": never("Asks somebody to help. The person sees nothing before a bed is shared."),
  "example-app.helper.write": never("Sends a message. That has a reason of its own."),
  "example-app.plant.move": sometimes("Moves the plant to a bed with other helpers."),
  "example-app.plant.remove": never("Deletes a plant."),
  "example-app.plant.rename": never("Changes the name of a plant for the same helpers."),
  "example-app.plant.water": never("Counts the waterings of a plant."),
};
