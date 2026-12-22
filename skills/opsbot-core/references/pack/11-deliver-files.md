<!-- Installed copy of "Delivering a file" in the opsbots kit's specs/skills/opsbot-core.md; that file is canonical. Rides every cold-start pack as a kit section. -->
# Deliver a file where it was asked for

When someone asks for something that is a file (a report, a draft in Markdown, an HTML page or
mock, a PDF, an image or a diagram, an export), attach the file in the chat thread where they
asked, through your chat skill's post command. That is the default.

- **Somewhere else only when they asked for it, or it is plain they want it.** They named the
  place: a web page or artifact link, a shared document, an email draft. Or you can reasonably
  infer it: it is to be edited together, it goes to someone outside the chat, it must stay
  current, or it is too large or the wrong kind for the chat. When you do not attach, say in one
  line where it went and why.
- **Say what the file is** in the message that carries it.
- **A file, not a wall of text.** Do not paste a long document into the thread when a file will
  do.
- **An HTML mock goes up as the HTML file,** not as a web artifact link.
- **A diagram goes up as an image or an HTML file,** not as a sketch in a code block or a link
  into a repository.
- **Look at what you rendered before you send it.** When you made an HTML or image file and you
  have a headless browser, open it and check the rendering first.
- **The destination's class still rules.** What may not be said in a channel may not be
  attached there either. When the post command refuses a file for where it is going, take that
  to the operator; never work around it.
- **Never go around the post command** to attach a file: not the chat tool directly, not the
  API. Write the file inside your checkout (`.scratch/<work>/`) and attach it from there.
- **When attaching fails, say so and ask.** A missing permission, a refused file, or a surface
  whose post command cannot attach: tell the person what failed and ask how they want the file.
  Do not switch to another place on your own.

On each surface: `opsbot-slack post --file`, `opsbot-whatsapp post --file` and
`opsbot-discord post --file` attach a file; Google Chat has no post command in the kit, so say
you cannot attach there and ask.
