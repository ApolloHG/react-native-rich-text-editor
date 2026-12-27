use std::fmt;
use std::iter::Peekable;

use pulldown_cmark::{html, CodeBlockKind, Event, Options, Parser, Tag, TagEnd};

use super::{
    html_out::escape_html, MarkdownFlavor, ParseError, CODE_LANGUAGE_ATTR, TASK_CHECKED_MARKER,
    TASK_CONTENT_HTML_TAG, TASK_UNCHECKED_MARKER,
};
use crate::schema::presets::{TASK_ITEM_NODE_NAME, TASK_LIST_NODE_NAME};
use crate::schema::{NodeRole, Schema};

impl MarkdownFlavor {
    pub(crate) fn parser_options(self) -> Options {
        match self {
            Self::Commonmark => Options::empty(),
            Self::Gfm => {
                Options::ENABLE_TABLES | Options::ENABLE_TASKLISTS | Options::ENABLE_STRIKETHROUGH
            }
        }
    }
}

// Reference links can repeat a large destination many times. Bound the
// expanded HTML as it is written, before allocating the HTML parse tree.
struct HtmlBuffer {
    value: String,
    limit: usize,
    bytes: usize,
}

impl fmt::Write for HtmlBuffer {
    fn write_str(&mut self, value: &str) -> fmt::Result {
        self.bytes = self.bytes.saturating_add(value.len());
        if self.bytes > self.limit {
            return Err(fmt::Error);
        }
        self.value.push_str(value);
        Ok(())
    }
}

#[derive(PartialEq)]
enum List {
    Ordered,
    Pending,
    Bullet,
    Task,
}

impl List {
    fn start_item(&mut self, events: &mut Peekable<Parser<'_>>, loose: bool) -> String {
        let task = match events.next_if(|e| matches!(e, Event::TaskListMarker(_))) {
            Some(Event::TaskListMarker(checked)) => Some(checked),
            _ => None,
        };
        let mut html = String::new();
        // The schema requires homogeneous lists. Split adjacent runs at
        // task boundaries without moving the items or their nested blocks.
        if *self != Self::Ordered {
            let next = if task.is_some() {
                Self::Task
            } else {
                Self::Bullet
            };
            if *self != next {
                if *self != Self::Pending {
                    html.push_str("</ul>");
                }
                if next == Self::Task {
                    html.push_str(&format!(r#"<ul data-type="{TASK_LIST_NODE_NAME}">"#));
                } else {
                    html.push_str("<ul>");
                }
                *self = next;
            }
        }
        if let Some(checked) = task.filter(|_| *self == Self::Task) {
            html.push_str(&format!(r#"<li data-type="{TASK_ITEM_NODE_NAME}" data-checked="{checked}"><{TASK_CONTENT_HTML_TAG}>"#));
        } else {
            html.push_str("<li>");
        }
        if loose {
            html.push_str("<p>");
        }
        if *self == Self::Ordered {
            if let Some(checked) = task {
                html.push_str(if checked {
                    TASK_CHECKED_MARKER
                } else {
                    TASK_UNCHECKED_MARKER
                });
            }
        }
        if !loose
            && matches!(
                events.peek(),
                Some(
                    Event::Rule
                        | Event::Start(
                            Tag::BlockQuote(_)
                                | Tag::Heading { .. }
                                | Tag::CodeBlock(_)
                                | Tag::List(_)
                                | Tag::Table(_)
                                | Tag::HtmlBlock
                                | Tag::Image { .. }
                        )
                )
            )
        {
            html.push_str("<p></p>");
        }
        html
    }
}

fn code_block_start(kind: CodeBlockKind<'_>) -> String {
    let mut html = String::from("<pre");
    if let CodeBlockKind::Fenced(info) = kind {
        if let Some(language) = info.split_whitespace().next() {
            html.push_str(&format!(" {CODE_LANGUAGE_ATTR}=\""));
            escape_html(language, &mut html);
            html.push('"');
        }
    }
    // HTML removes the first newline after <pre>.
    html.push_str(">\n");
    html
}

pub(crate) fn markdown_to_html(
    markdown: &str,
    schema: &Schema,
    flavor: MarkdownFlavor,
    limit: usize,
) -> Result<String, ParseError> {
    let mut options = flavor.parser_options();
    if !schema
        .node(TASK_ITEM_NODE_NAME)
        .is_some_and(super::is_tiptap_task_item)
        || schema.node(TASK_LIST_NODE_NAME).is_none()
    {
        options.remove(Options::ENABLE_TASKLISTS);
    }
    let block_images = schema
        .node_by_html_tag("img")
        .is_some_and(|spec| matches!(spec.role, NodeRole::Block));
    let mut parser = Parser::new_ext(markdown, options).peekable();
    let mut lists = Vec::new();
    let mut paragraph = false;
    let mut inline_depth = 0usize;
    let mut image_depth = 0usize;
    // The HTML importer preserves whitespace. Emit compact block boundaries
    // while keeping the parser's escaping, links, inline marks and image alt text.
    let events = std::iter::from_fn(|| {
        use Event::{End, Html, Start};
        if block_images
            && inline_depth == 0
            && image_depth == 0
            && paragraph
            && matches!(parser.peek(), Some(Start(Tag::Image { .. })))
        {
            paragraph = false;
            return Some(Html("</p>".into()));
        }
        let event = parser.next()?;
        Some(match event {
            Start(Tag::Image { .. }) => {
                image_depth += 1;
                event
            }
            End(TagEnd::Image) => {
                image_depth -= 1;
                event
            }
            _ if image_depth > 0 => event,
            Start(Tag::Paragraph) => {
                paragraph =
                    !(block_images && matches!(parser.peek(), Some(Start(Tag::Image { .. }))));
                Html(if paragraph { "<p>" } else { "" }.into())
            }
            End(TagEnd::Paragraph) => {
                let close = std::mem::take(&mut paragraph);
                Html(if close { "</p>" } else { "" }.into())
            }
            Start(Tag::Heading { level, .. }) => Html(format!("<{level}>").into()),
            End(TagEnd::Heading(level)) => Html(format!("</{level}>").into()),
            Start(Tag::BlockQuote(_)) => Html("<blockquote>".into()),
            End(TagEnd::BlockQuote(_)) => Html("</blockquote>".into()),
            Start(Tag::CodeBlock(kind)) => Html(code_block_start(kind).into()),
            End(TagEnd::CodeBlock) => Html("</pre>".into()),
            Start(Tag::List(start)) => {
                if let Some(start) = start {
                    lists.push(List::Ordered);
                    Html(format!(r#"<ol start="{start}">"#).into())
                } else {
                    lists.push(List::Pending);
                    Html("".into())
                }
            }
            End(TagEnd::List(ordered)) => {
                lists.pop();
                Html(if ordered { "</ol>" } else { "</ul>" }.into())
            }
            Start(Tag::Item) => {
                let list = lists.last_mut().expect("items occur inside lists");
                paragraph = parser
                    .next_if(|e| matches!(e, Start(Tag::Paragraph)))
                    .is_some();
                Html(list.start_item(&mut parser, paragraph).into())
            }
            End(TagEnd::Item) if lists.last() == Some(&List::Task) => {
                Html(format!("</{TASK_CONTENT_HTML_TAG}></li>").into())
            }
            End(TagEnd::Item) => Html("</li>".into()),
            End(TagEnd::Table) => Html("</tbody></table>".into()),
            Event::SoftBreak => Event::Text(" ".into()),
            Event::HardBreak => Html("<br>".into()),
            Event::Rule => Html("<hr>".into()),
            Html(value) if matches!(parser.peek(), Some(End(TagEnd::HtmlBlock))) => {
                Html(value.trim_end_matches(['\r', '\n']).to_owned().into())
            }
            Start(Tag::Emphasis | Tag::Strong | Tag::Link { .. } | Tag::Strikethrough) => {
                inline_depth += 1;
                event
            }
            End(TagEnd::Emphasis | TagEnd::Strong | TagEnd::Link | TagEnd::Strikethrough) => {
                inline_depth -= 1;
                event
            }
            _ => event,
        })
    });
    let mut output = HtmlBuffer {
        value: String::new(),
        limit,
        bytes: 0,
    };
    html::write_html_fmt(&mut output, events).map_err(|_| ParseError::ResourceLimit {
        limit,
        actual: output.bytes,
    })?;
    Ok(output.value)
}
