import React, { useState, useEffect, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { apiErrorMessage } from "../design/apiErrors";
import { 
  MessageSquare, Plus, Search, Filter, X, 
  Clock, AlertCircle, CheckCircle, ChevronRight, ChevronDown,
  Send, Archive, RefreshCw, Loader2, HelpCircle, Shield,
  FileText, Activity, Layers, Link2, Paperclip, Check, ArrowLeft
} from "lucide-react";
// Requirement 1.1: the single token source. This page used to declare a competing
// local `C`, then read the `ui-legacy/primitives` shim; it reads `design/tokens.js`
// directly now (task 27.2). The layout is unchanged — every value below is the one
// the shim already returned (§17.2).
import { token } from "../design/tokens";
import { alpha } from "../design/alpha";

/**
 * The not-available marker, as everywhere else in `ds/` (design.md §3.2): a count the server
 * did not report renders as this, **never as `0`** (Requirement 14.5).
 *
 * Declared locally rather than imported, which is the pattern `ds/Chart.jsx`,
 * `ds/DataTable.jsx` and `ds/Metric.jsx` already each follow. The alternative is importing it
 * from one of those three, and the cheapest of them still drags its module in — `ds/Chart.jsx`
 * brings recharts. `App.jsx` mounts this page WITHOUT a `Suspense` boundary, so anything this
 * file imports lands in the entry chunk. One em dash is not worth that.
 */
const NOT_AVAILABLE = '—';

/*
 * ── Ticket status and priority, on the one palette ────────────────────────
 *
 * These two maps used to hold a palette of their own — seven hues, none of them in
 * `styles/tokens.css`: #ff4757, #ffd700, #ff8c00, #00d4aa and #6b9bb8, plus
 * #00d4ff (the brand, spelled as a literal) and an `rgba(42, 74, 94, …)` slate
 * wash. So an OPEN chip here rendered a different red from every `ds/StatusBadge`
 * on every other page, and a RESOLVED chip a different green. Only the hues move;
 * every `label`, every `icon` and the `{ bg, text }` shape are untouched, so no
 * call site below changes.
 *
 * The palette carries ONE red, ONE amber, ONE green, the brand cyan and ONE
 * neutral, which is four content-bearing hues for six states. The two that share
 * are `in_progress` and `waiting_for_support`, and they shared already: #ffd700
 * and #ff8c00 are both yellow-orange at 12% in a 9px chip, and both carried the
 * same `Clock` icon. `tokens.css` made exactly this collapse once before
 * ("C.gold #F59E0B and C.warning #FFB74D collapse to #F59E0B"). Each of the six
 * still states its own word, which is what the chip was always read by.
 */
const STATUS_CONFIG = {
  open: { bg: token.status.error.wash, text: token.status.error.fg, label: "OPEN", icon: AlertCircle },
  in_progress: { bg: token.status.warning.wash, text: token.status.warning.fg, label: "IN PROGRESS", icon: Clock },
  waiting_for_user: { bg: token.brand.wash, text: token.brand.base, label: "WAITING ON YOU", icon: MessageSquare },
  waiting_for_support: { bg: token.status.warning.wash, text: token.status.warning.fg, label: "WAITING ON SUPPORT", icon: Clock },
  resolved: { bg: token.status.profit.wash, text: token.status.profit.fg, label: "RESOLVED", icon: CheckCircle },
  closed: { bg: token.status.neutral.wash, text: token.content.secondary, label: "CLOSED", icon: Archive }
};

/*
 * `low` takes `content.secondary` rather than `status.neutral.fg` for its text even
 * though `tokens.css` gives the two the same #8B95A5: the chip's content is a word,
 * and `content.secondary` is the name for neutral TEXT (6.2:1). `content.muted` is
 * marked NON-TEXT ONLY at 3.2:1 and is not an option here.
 */
const PRIORITY_CONFIG = {
  low: { bg: token.status.neutral.wash, text: token.content.secondary },
  medium: { bg: token.brand.wash, text: token.brand.base },
  high: { bg: token.status.warning.wash, text: token.status.warning.fg },
  urgent: { bg: token.status.error.wash, text: token.status.error.fg }
};

const CATEGORIES = {
  general: { label: "General", icon: HelpCircle },
  technical: { label: "Technical", icon: Activity },
  trading: { label: "Trading / Execution", icon: Layers },
  billing: { label: "Billing", icon: FileText },
  security: { label: "Security & 2FA", icon: Shield },
  feature: { label: "Feature Request", icon: Plus }
};

export default function SupportCenter() {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('tickets'); // 'tickets', 'faqs', 'create', 'detail'
  const [selectedTicket, setSelectedTicket] = useState(null);
  const [tickets, setTickets] = useState([]);
  const [faqs, setFaqs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [faqLoading, setFaqLoading] = useState(false);
  const [error, setError] = useState(null);
  const [successMessage, setSuccessMessage] = useState(null);
  
  // Expanded FAQ items
  const [expandedFaq, setExpandedFaq] = useState(null);
  const [faqCategory, setFaqCategory] = useState('all');
  const [faqSearch, setFaqSearch] = useState('');

  // Filters for tickets
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  
  // Create ticket form
  const [formData, setFormData] = useState({
    subject: '',
    description: '',
    category: 'trading',
    priority: 'medium',
    related_feature: '',
    strategy_id: '',
    order_id: '',
    attachment_name: ''
  });
  const [submitting, setSubmitting] = useState(false);
  
  // Comment / reply form
  const [commentText, setCommentText] = useState('');
  const [submittingComment, setSubmittingComment] = useState(false);

  // Load tickets on mount
  const loadTickets = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const response = await api.support.getTickets({
        status: statusFilter !== 'all' ? statusFilter : undefined,
        category: categoryFilter !== 'all' ? categoryFilter : undefined,
        priority: priorityFilter !== 'all' ? priorityFilter : undefined,
        search: searchQuery || undefined
      });
      setTickets(response.tickets || []);
    } catch (err) {
      console.error('Failed to load tickets:', err);
      setError('Failed to load support tickets. Please refresh.');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, categoryFilter, priorityFilter, searchQuery]);

  const loadFaqs = useCallback(async () => {
    try {
      setFaqLoading(true);
      const res = await api.support.getFaqs({
        category: faqCategory !== 'all' ? faqCategory : undefined,
        search: faqSearch || undefined
      });
      setFaqs(res.faqs || []);
    } catch (err) {
      console.error('Failed to load FAQs:', err);
    } finally {
      setFaqLoading(false);
    }
  }, [faqCategory, faqSearch]);

  useEffect(() => {
    loadTickets();
  }, [loadTickets]);

  useEffect(() => {
    if (activeTab === 'faqs') {
      loadFaqs();
    }
  }, [activeTab, loadFaqs]);

  const loadTicketDetail = async (ticketId) => {
    try {
      setLoading(true);
      setError(null);
      const ticket = await api.support.getTicket(ticketId);
      setSelectedTicket(ticket);
      setActiveTab('detail');
    } catch (err) {
      console.error('Failed to load ticket:', err);
      setError('Failed to load ticket details.');
    } finally {
      setLoading(false);
    }
  };

  const handleCreateTicket = async (e) => {
    e.preventDefault();
    if (!formData.subject.trim() || !formData.description.trim()) {
      setError('Subject and description are required.');
      return;
    }
    
    setSubmitting(true);
    setError(null);
    try {
      const payload = {
        subject: formData.subject.trim(),
        description: formData.description.trim(),
        category: formData.category,
        priority: formData.priority,
        related_feature: formData.related_feature.trim() || undefined,
        strategy_id: formData.strategy_id.trim() || undefined,
        order_id: formData.order_id.trim() || undefined,
      };

      if (formData.attachment_name.trim()) {
        payload.attachment = {
          filename: formData.attachment_name.trim(),
          file_size: 1024,
          content_type: 'application/octet-stream'
        };
      }

      const res = await api.support.createTicket(payload);
      setSuccessMessage(`Ticket #${res.ticket_id} created successfully! Our team will review shortly.`);
      setTimeout(() => setSuccessMessage(null), 5000);
      
      // Reset form
      setFormData({
        subject: '',
        description: '',
        category: 'trading',
        priority: 'medium',
        related_feature: '',
        strategy_id: '',
        order_id: '',
        attachment_name: ''
      });

      await loadTickets();
      setActiveTab('tickets');
    } catch (err) {
      console.error('Failed to create ticket:', err);
      setError(apiErrorMessage(err, 'Failed to create ticket. Please check your inputs.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddComment = async (e) => {
    e.preventDefault();
    if (!commentText.trim() || !selectedTicket) return;
    
    setSubmittingComment(true);
    setError(null);
    try {
      await api.support.addComment(selectedTicket.id, { message: commentText.trim() });
      await loadTicketDetail(selectedTicket.id);
      setCommentText('');
    } catch (err) {
      console.error('Failed to add comment:', err);
      setError(apiErrorMessage(err, 'Failed to submit comment. Please try again.'));
    } finally {
      setSubmittingComment(false);
    }
  };

  const handleStatusTransition = async (newStatus) => {
    if (!selectedTicket) return;
    try {
      await api.support.updateTicket(selectedTicket.id, newStatus);
      await loadTicketDetail(selectedTicket.id);
      await loadTickets();
    } catch (err) {
      console.error('Failed to update ticket status:', err);
      setError('Failed to update status.');
    }
  };

  return (
    <div style={{ background: token.surface.panel, minHeight: "100%", display: "flex", flexDirection: "column", flex: 1, padding: 24 }}>
      {/* Top Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20, borderBottom: `1px solid ${token.line.default}`, paddingBottom: 16 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div style={{ background: token.brand.wash, border: `1px solid ${alpha(token.brand.base, 25)}`, padding: 8, borderRadius: 10 }}>
            <HelpCircle size={22} color={token.brand.base} />
          </div>
          <div>
            <h1 style={{ color: token.content.primary, fontSize: token.text.page /* was 20: h1 page title */, fontWeight: 700, margin: 0 }}>
              Support & Help Center
            </h1>
            <div style={{ color: token.content.secondary, fontSize: token.text.body /* was 13: sentence */, marginTop: 2 }}>
              Get help from our team, track your requests and browse the knowledge base
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div style={{ display: "flex", gap: 8 }}>
          <button
            onClick={() => { setActiveTab('faqs'); setSelectedTicket(null); }}
            style={{
              background: activeTab === 'faqs' ? token.brand.wash : token.surface.inset,
              color: activeTab === 'faqs' ? token.brand.base : token.content.secondary,
              border: `1px solid ${activeTab === 'faqs' ? token.brand.base : token.line.default}`,
              padding: "8px 14px", borderRadius: 8, fontSize: token.text.body /* was 11: control */, fontWeight: 700,
              fontFamily: "monospace", cursor: "pointer", display: "flex", alignItems: "center", gap: 6
            }}
          >
            <HelpCircle size={13} />
            Knowledge Base & FAQs
          </button>

          <button
            onClick={() => { setActiveTab('tickets'); setSelectedTicket(null); loadTickets(); }}
            style={{
              background: activeTab === 'tickets' ? token.brand.wash : token.surface.inset,
              color: activeTab === 'tickets' ? token.brand.base : token.content.secondary,
              border: `1px solid ${activeTab === 'tickets' ? token.brand.base : token.line.default}`,
              padding: "8px 14px", borderRadius: 8, fontSize: token.text.body /* was 11: control */, fontWeight: 700,
              fontFamily: "monospace", cursor: "pointer", display: "flex", alignItems: "center", gap: 6
            }}
          >
            <MessageSquare size={13} />
            {/* `tickets` is `[]` both before the read and after a FAILED one, so printing its
                length unconditionally told a user they have zero tickets whenever the read
                broke. That is the absent-vs-zero defect, on the one page a user reaches when
                something is already wrong. A count nobody knows renders as the marker. */}
            My Tickets ({error ? NOT_AVAILABLE : tickets.length})
          </button>

          <button
            onClick={() => { setActiveTab('create'); setSelectedTicket(null); }}
            style={{
              background: activeTab === 'create' ? token.status.profit.fg : token.brand.base,
              color: token.content.inverse, border: "none",
              padding: "8px 16px", borderRadius: 8, fontSize: token.text.body /* was 11: control */, fontWeight: 900,
              fontFamily: "monospace", cursor: "pointer", display: "flex", alignItems: "center", gap: 6
            }}
          >
            <Plus size={14} strokeWidth={3} />
            New Support Request
          </button>
        </div>
      </div>

      {/* Global Alerts */}
      {successMessage && (
        <div style={{ background: token.status.profit.wash, border: `1px solid ${alpha(token.status.profit.fg, 25)}`, borderRadius: 8, padding: "10px 16px", marginBottom: 16, display: "flex", alignItems: "center", gap: 8, color: token.status.profit.fg, fontSize: token.text.body /* was 12: sentence */, fontFamily: "monospace" }}>
          <CheckCircle size={16} />
          {successMessage}
        </div>
      )}

      {error && (
        <div style={{ background: token.status.loss.wash, border: `1px solid ${alpha(token.status.loss.fg, 25)}`, borderRadius: 8, padding: "10px 16px", marginBottom: 16, display: "flex", alignItems: "center", gap: 8, color: token.status.loss.fg, fontSize: token.text.body /* was 12: sentence */, fontFamily: "monospace" }}>
          <AlertCircle size={16} />
          <span style={{ flex: 1 }}>{error}</span>
          {/*
            A11Y-01. This was an icon with no accessible name, so it announced as "button" and
            a screen reader user could not tell it from any other — axe reported it as the
            `button-name` critical violation on this route. The 14px glyph was also the whole
            hit area at 14x14, against the 24x24 minimum (WCAG 2.5.8), which makes it the
            hardest control on the page to hit while being the one that clears an error.

            `type="button"`: it sits inside a view that also submits a ticket form, and a
            `<button>` with no type defaults to `submit`.
          */}
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss this error"
            style={{
              background: "transparent",
              border: "none",
              color: token.status.loss.fg,
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              minWidth: 24,
              minHeight: 24,
              padding: 0,
              flexShrink: 0,
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}

      {/* TAB 1: KNOWLEDGE BASE & FAQS */}
      {activeTab === 'faqs' && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {/* Search and Category Filter */}
          <div style={{ background: token.surface.raised, border: `1px solid ${token.line.default}`, borderRadius: 12, padding: 16, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ flex: 1, minWidth: 260, position: "relative" }}>
              <Search size={14} style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: token.content.muted }} />
              <input
                value={faqSearch}
                onChange={e => setFaqSearch(e.target.value)}
                placeholder="Search diagnostic topics, risk rules, CCXT endpoints..."
                style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "9px 12px 9px 36px", borderRadius: 6, fontSize: token.text.body /* was 11: input */, fontFamily: "monospace", outline: "none" }}
              />
            </div>

            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {["all", "trading", "exchanges", "risk", "security", "technical", "billing"].map(cat => (
                <button
                  key={cat}
                  onClick={() => setFaqCategory(cat)}
                  style={{
                    background: faqCategory === cat ? token.brand.wash : token.surface.inset,
                    color: faqCategory === cat ? token.brand.base : token.content.secondary,
                    border: `1px solid ${faqCategory === cat ? token.brand.base : token.line.default}`,
                    padding: "6px 10px", borderRadius: 6, fontSize: token.text.micro /* was 10: filter chip */, fontFamily: "monospace", fontWeight: 700,
                    textTransform: "uppercase", cursor: "pointer"
                  }}
                >
                  {cat}
                </button>
              ))}
            </div>
          </div>

          {/* FAQ Accordion */}
          {faqLoading ? (
            <div style={{ textAlign: "center", padding: 40 }}><Loader2 size={24} className="animate-spin" color={token.brand.base} /></div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {faqs.map(item => {
                const isExpanded = expandedFaq === item.id;
                return (
                  <div
                    key={item.id}
                    style={{
                      background: token.surface.raised, border: `1px solid ${isExpanded ? token.brand.base : token.line.default}`,
                      borderRadius: 10, padding: "14px 18px", transition: "all 0.15s", cursor: "pointer"
                    }}
                    // A pointer-only disclosure cannot be opened without a mouse. It is a
                    // button that expands a region, so it gets the role, aria-expanded, a
                    // tab stop and Enter/Space activation.
                    role="button"
                    aria-expanded={isExpanded}
                    tabIndex={0}
                    onClick={() => setExpandedFaq(isExpanded ? null : item.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
                        // Space scrolls the page by default, which would move the entry out
                        // from under the reader who just opened it.
                        event.preventDefault();
                        setExpandedFaq(isExpanded ? null : item.id);
                      }
                    }}
                  >
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span style={{ background: token.brand.wash, color: token.brand.base, fontSize: token.text.micro /* was 9: chip */, fontFamily: "monospace", fontWeight: 900, padding: "2px 6px", borderRadius: 4, textTransform: "uppercase" }}>
                          {item.category}
                        </span>
                        <span style={{ color: token.content.primary, fontSize: token.text.body /* was 13: sentence */, fontWeight: 700, fontFamily: "monospace" }}>
                          {item.question}
                        </span>
                      </div>
                      {isExpanded ? <ChevronDown size={16} color={token.brand.base} /> : <ChevronRight size={16} color={token.content.muted} />}
                    </div>

                    {isExpanded && (
                      <div style={{ marginTop: 12, paddingTop: 12, borderTop: `1px solid ${token.line.default}`, color: token.content.secondary, fontSize: token.text.body /* was 12: sentence */, lineHeight: 1.6, fontFamily: "monospace" }}>
                        {item.answer}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: MY TICKETS (LIST VIEW) */}
      {activeTab === 'tickets' && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {/* Filter Bar */}
          <div style={{ background: token.surface.raised, border: `1px solid ${token.line.default}`, borderRadius: 12, padding: 14, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <div style={{ flex: 1, minWidth: 200, position: "relative" }}>
              <Search size={14} style={{ position: "absolute", left: 10, top: "50%", transform: "translateY(-50%)", color: token.content.muted }} />
              <input
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search ticket subject, error codes, ID..."
                style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "8px 10px 8px 32px", borderRadius: 6, fontSize: token.text.body /* was 11: input */, fontFamily: "monospace", outline: "none" }}
              />
            </div>

            {/*
              A11Y-01. These three filters had no accessible name — axe reported `select-name`
              x3, critical, on this route. Each one's first option reads "Status: All",
              "Category: All", "Priority: All", which is what a sighted user reads as the
              label; but an option is not a name, and the moment a filter is changed that text
              is replaced by the chosen value, so a screen reader user hears "Open" with
              nothing saying open WHAT.

              `aria-label` rather than a visible `<label>`: the ticket form below already uses
              `<label htmlFor>` for its own category and priority selects, and adding visible
              labels to a one-line filter bar would either wrap it or repeat the word already
              inside each control. The name is the thing that was missing, not the text.
            */}
            {/* Status Filter */}
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              aria-label="Filter tickets by status"
              style={{ background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "8px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: select */, fontFamily: "monospace", outline: "none", cursor: "pointer" }}
            >
              <option value="all">Status: All</option>
              <option value="open">Open</option>
              <option value="in_progress">In Progress</option>
              <option value="waiting_for_user">Waiting on You</option>
              <option value="resolved">Resolved</option>
              <option value="closed">Closed</option>
            </select>

            {/* Category Filter */}
            <select
              value={categoryFilter}
              onChange={e => setCategoryFilter(e.target.value)}
              aria-label="Filter tickets by category"
              style={{ background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "8px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: select */, fontFamily: "monospace", outline: "none", cursor: "pointer" }}
            >
              <option value="all">Category: All</option>
              <option value="trading">Trading / Execution</option>
              <option value="technical">Technical</option>
              <option value="billing">Billing</option>
              <option value="security">Security</option>
              <option value="general">General</option>
            </select>

            {/* Priority Filter */}
            <select
              value={priorityFilter}
              onChange={e => setPriorityFilter(e.target.value)}
              aria-label="Filter tickets by priority"
              style={{ background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "8px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: select */, fontFamily: "monospace", outline: "none", cursor: "pointer" }}
            >
              <option value="all">Priority: All</option>
              <option value="urgent">Urgent</option>
              <option value="high">High</option>
              <option value="medium">Medium</option>
              <option value="low">Low</option>
            </select>

            <button
              onClick={loadTickets}
              style={{ background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.secondary, padding: "8px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: control */, fontFamily: "monospace", cursor: "pointer", display: "flex", alignItems: "center", gap: 6 }}
            >
              <RefreshCw size={12} />
              Refresh
            </button>
          </div>

          {/* Ticket Listing */}
          {loading ? (
            <div style={{ textAlign: "center", padding: 60 }}><Loader2 size={24} className="animate-spin" color={token.brand.base} /></div>
          ) : error ? (
            /* A failed read is not an empty list. Before this branch existed, a rejected
               `getTickets` fell through to "No Support Tickets Found", which states a fact
               about the account that nobody measured — while the banner above simultaneously
               said the read had failed. The two contradicted each other on the same screen.
               The region now says only what is true: the list is not known. The banner above
               keeps the reason and the recovery, so this does not restate them. */
            <div style={{ background: token.surface.raised, border: `1px dashed ${token.line.default}`, borderRadius: 12, padding: 60, textAlign: "center" }}>
              <AlertCircle size={32} color={token.content.muted} style={{ margin: "0 auto 12px" }} />
              {/* Sized from the type scale, not from the sibling empty state's raw `14` and
                  `11`. Copying those would have RAISED this file's `absolute-font-sizes` entry
                  from 69 to 71, and that budget only ever falls. Resolved by §2.4's procedure
                  instead: the first line names a region, so Q8 → `title`; the second is a
                  sentence, so Q1 → `body` (13px, a step up from the 11 its sibling uses — Q1
                  overrides the current number by design). */}
              <div style={{ color: token.content.primary, fontSize: token.text.title, fontWeight: 700, fontFamily: "monospace", marginBottom: 6 }}>Tickets Unavailable {NOT_AVAILABLE}</div>
              <div style={{ color: token.content.secondary, fontSize: token.text.body, fontFamily: "monospace" }}>Your ticket list could not be read, so it is not shown. This is not a statement that you have none.</div>
            </div>
          ) : tickets.length === 0 ? (
            <div style={{ background: token.surface.raised, border: `1px dashed ${token.line.default}`, borderRadius: 12, padding: 60, textAlign: "center" }}>
              <MessageSquare size={32} color={token.content.muted} style={{ margin: "0 auto 12px" }} />
              <div style={{ color: token.content.primary, fontSize: token.text.title /* was 14: heading */, fontWeight: 700, fontFamily: "monospace", marginBottom: 6 }}>No Support Tickets Found</div>
              <div style={{ color: token.content.secondary, fontSize: token.text.body /* was 11: sentence */, fontFamily: "monospace", marginBottom: 16 }}>Need assistance with exchange keys, order routing, or risk rules? Submit a ticket.</div>
              <button
                onClick={() => setActiveTab('create')}
                style={{ background: token.brand.base, color: token.content.inverse, border: "none", padding: "8px 16px", borderRadius: 8, fontSize: token.text.body /* was 11: control */, fontWeight: 900, fontFamily: "monospace", cursor: "pointer" }}
              >
                Create New Ticket
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {tickets.map(t => {
                const status = STATUS_CONFIG[t.status] || STATUS_CONFIG.open;
                const priority = PRIORITY_CONFIG[t.priority] || PRIORITY_CONFIG.medium;
                const StatusIcon = status.icon;

                return (
                  <div
                    key={t.id}
                    // A pointer-only row cannot be opened without a mouse. It activates a
                    // ticket, so it gets the button role, a tab stop and Enter/Space.
                    role="button"
                    tabIndex={0}
                    aria-label={`Open ticket ${t.subject || t.id}`}
                    onClick={() => loadTicketDetail(t.id)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
                        // Space scrolls the page by default, which would move the list out
                        // from under the row just activated.
                        event.preventDefault();
                        loadTicketDetail(t.id);
                      }
                    }}
                    style={{
                      background: token.surface.raised, border: `1px solid ${token.line.default}`, borderRadius: 10,
                      padding: "14px 18px", display: "flex", alignItems: "center", gap: 14,
                      cursor: "pointer", transition: "all 0.15s"
                    }}
                    // `border-brand`, not Tailwind's default `cyan-500` (#06B6D4) ramp, which
                    // had no token behind it and was a different cyan from the brand.
                    className="hover:border-brand/40"
                  >
                    <div style={{ background: status.bg, color: status.text, padding: 8, borderRadius: 8 }}>
                      <StatusIcon size={16} />
                    </div>

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                        <span style={{ color: token.content.muted, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700 }}>#{t.id}</span>
                        <span style={{ color: token.content.primary, fontSize: token.text.body /* was 13: value */, fontWeight: 700, fontFamily: "monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {t.subject}
                        </span>
                        {t.has_unread && (
                          <span style={{ background: token.brand.base, color: token.content.inverse, fontSize: token.text.micro /* was 9: chip */, fontWeight: 900, padding: "1px 5px", borderRadius: 10, fontFamily: "monospace" }}>
                            NEW REPLY
                          </span>
                        )}
                      </div>

                      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                        <span style={{ background: status.bg, color: status.text, fontSize: token.text.micro /* was 9: chip */, fontWeight: 900, fontFamily: "monospace", padding: "2px 6px", borderRadius: 4 }}>
                          {status.label}
                        </span>
                        <span style={{ background: priority.bg, color: priority.text, fontSize: token.text.micro /* was 9: chip */, fontWeight: 900, fontFamily: "monospace", padding: "2px 6px", borderRadius: 4, textTransform: "uppercase" }}>
                          {t.priority}
                        </span>
                        <span style={{ color: token.content.muted, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace" }}>
                          Category: {CATEGORIES[t.category]?.label || t.category}
                        </span>
                        <span style={{ color: token.content.muted, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace" }}>
                          Updated: {new Date(t.updated_at || t.created_at).toLocaleString()}
                        </span>
                      </div>
                    </div>

                    <div style={{ display: "flex", alignItems: "center", gap: 6, color: token.content.secondary, fontSize: token.text.small /* was 11: cell */, fontFamily: "monospace" }}>
                      <MessageSquare size={13} />
                      <span>{t.comment_count || 0}</span>
                      <ChevronRight size={16} color={token.content.muted} style={{ marginLeft: 4 }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CREATE TICKET */}
      {activeTab === 'create' && (
        <div style={{ background: token.surface.raised, border: `1px solid ${token.line.default}`, borderRadius: 12, padding: 24, maxWidth: 800 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 20, borderBottom: `1px solid ${token.line.default}`, paddingBottom: 12 }}>
            <button
              onClick={() => setActiveTab('tickets')}
              style={{ background: "transparent", border: "none", color: token.content.secondary, cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}
            >
              <ArrowLeft size={16} />
              <span style={{ fontSize: token.text.body /* was 11: control */, fontFamily: "monospace" }}>Back to Tickets</span>
            </button>
            <h2 style={{ color: token.content.primary, fontSize: token.text.section /* was 16: h2 heading */, fontWeight: 900, fontFamily: "monospace", margin: 0 }}>Create Support Request</h2>
          </div>

          <form onSubmit={handleCreateTicket} style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {/* Subject */}
            <div>
              <label htmlFor="support-ticket-subject" style={{ color: token.content.secondary, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 6 }}>
                Issue Subject *
              </label>
              <input
                id="support-ticket-subject"
                value={formData.subject}
                onChange={e => setFormData({ ...formData, subject: e.target.value })}
                placeholder="E.g., Bybit Testnet WebSocket Disconnect on BTCUSDT Linear"
                maxLength={200}
                required
                style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "10px 12px", borderRadius: 6, fontSize: token.text.body /* was 12: input */, fontFamily: "monospace", outline: "none" }}
              />
            </div>

            {/* Category & Priority */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div>
                <label htmlFor="support-ticket-category" style={{ color: token.content.secondary, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 6 }}>
                  Category *
                </label>
                <select
                  id="support-ticket-category"
                  value={formData.category}
                  onChange={e => setFormData({ ...formData, category: e.target.value })}
                  style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "10px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: select */, fontFamily: "monospace", outline: "none", cursor: "pointer" }}
                >
                  <option value="trading">Trading / Live Execution</option>
                  <option value="technical">Technical / DAG Compiler</option>
                  <option value="security">Security / 2FA / Keys</option>
                  <option value="billing">Billing / Invoices</option>
                  <option value="feature">Feature Request</option>
                  <option value="general">General Question</option>
                </select>
              </div>

              <div>
                <label htmlFor="support-ticket-priority" style={{ color: token.content.secondary, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 6 }}>
                  Priority Level *
                </label>
                <select
                  id="support-ticket-priority"
                  value={formData.priority}
                  onChange={e => setFormData({ ...formData, priority: e.target.value })}
                  style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "10px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: select */, fontFamily: "monospace", outline: "none", cursor: "pointer" }}
                >
                  <option value="low">Low (General question)</option>
                  <option value="medium">Medium (Standard issue)</option>
                  <option value="high">High (Execution latency / error)</option>
                  <option value="urgent">Urgent (Trading outage)</option>
                </select>
              </div>
            </div>

            {/* Optional References */}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
              <div>
                <label htmlFor="support-ticket-strategy-id" style={{ color: token.content.secondary, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 6 }}>
                  Strategy ID (Optional)
                </label>
                <input
                  id="support-ticket-strategy-id"
                  value={formData.strategy_id}
                  onChange={e => setFormData({ ...formData, strategy_id: e.target.value })}
                  placeholder="strat_..."
                  style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "10px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: input */, fontFamily: "monospace", outline: "none" }}
                />
              </div>

              <div>
                <label htmlFor="support-ticket-order-id" style={{ color: token.content.secondary, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 6 }}>
                  Order / Execution ID (Optional)
                </label>
                <input
                  id="support-ticket-order-id"
                  value={formData.order_id}
                  onChange={e => setFormData({ ...formData, order_id: e.target.value })}
                  placeholder="ord_..."
                  style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "10px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: input */, fontFamily: "monospace", outline: "none" }}
                />
              </div>
            </div>

            {/* Description */}
            <div>
              <label htmlFor="support-ticket-description" style={{ color: token.content.secondary, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 6 }}>
                Description & Reproduction Steps *
              </label>
              <textarea
                id="support-ticket-description"
                value={formData.description}
                onChange={e => setFormData({ ...formData, description: e.target.value })}
                placeholder="Provide detailed diagnostic logs, steps to reproduce, or order context. Never include raw API secrets or private keys."
                minLength={10}
                maxLength={5000}
                required
                style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "12px", borderRadius: 6, fontSize: token.text.body /* was 12: textarea */, fontFamily: "monospace", outline: "none", minHeight: 140, resize: "vertical" }}
              />
              <div style={{ color: token.content.muted, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", textAlign: "right", marginTop: 4 }}>
                {formData.description.length} / 5000 chars
              </div>
            </div>

            {/* Safe Attachment Simulation */}
            <div>
              <label htmlFor="support-ticket-attachment-name" style={{ color: token.content.secondary, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 6 }}>
                Attachment Filename / Log Trace (Optional)
              </label>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Paperclip size={14} color={token.content.muted} />
                <input
                  id="support-ticket-attachment-name"
                  value={formData.attachment_name}
                  onChange={e => setFormData({ ...formData, attachment_name: e.target.value })}
                  placeholder="e.g. execution_trace_bybit.log or signal_screenshot.png"
                  style={{ flex: 1, background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "8px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: input */, fontFamily: "monospace", outline: "none" }}
                />
              </div>
            </div>

            {/* Submit Actions */}
            <div style={{ display: "flex", gap: 12, justifyContent: "flex-end", marginTop: 8 }}>
              <button
                type="button"
                onClick={() => setActiveTab('tickets')}
                style={{ background: "transparent", border: `1px solid ${token.line.default}`, color: token.content.secondary, padding: "10px 18px", borderRadius: 8, fontSize: token.text.body /* was 11: control */, fontWeight: 700, fontFamily: "monospace", cursor: "pointer" }}
              >
                Cancel
              </button>

              <button
                type="submit"
                disabled={submitting}
                style={{ background: submitting ? token.content.muted : token.brand.base, color: token.content.inverse, border: "none", padding: "10px 22px", borderRadius: 8, fontSize: token.text.body /* was 11: control */, fontWeight: 900, fontFamily: "monospace", cursor: submitting ? "not-allowed" : "pointer", display: "flex", alignItems: "center", gap: 6 }}
              >
                {submitting ? <Loader2 size={14} className="animate-spin" /> : <Send size={14} />}
                Submit Request
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAB 4: TICKET DETAIL */}
      {activeTab === 'detail' && selectedTicket && (
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {/* Detail Header Card */}
          <div style={{ background: token.surface.raised, border: `1px solid ${token.line.default}`, borderRadius: 12, padding: 18 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <button
                  onClick={() => { setActiveTab('tickets'); loadTickets(); }}
                  style={{ background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.secondary, padding: "6px 10px", borderRadius: 6, cursor: "pointer", display: "flex", alignItems: "center", gap: 4 }}
                >
                  <ArrowLeft size={14} />
                  <span style={{ fontSize: token.text.body /* was 10: control */, fontFamily: "monospace" }}>Back</span>
                </button>
                <span style={{ color: token.content.muted, fontSize: token.text.micro /* was 11: label harmonised with the list view */, fontFamily: "monospace", fontWeight: 700 }}>#{selectedTicket.id}</span>
              </div>

              {/* Status Actions */}
              <div style={{ display: "flex", gap: 8 }}>
                {selectedTicket.status !== 'closed' ? (
                  <button
                    onClick={() => handleStatusTransition('closed')}
                    style={{ background: token.status.loss.wash, border: `1px solid ${alpha(token.status.loss.fg, 25)}`, color: token.status.loss.fg, padding: "6px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: control */, fontWeight: 700, fontFamily: "monospace", cursor: "pointer" }}
                  >
                    Close Ticket
                  </button>
                ) : (
                  <button
                    onClick={() => handleStatusTransition('reopen')}
                    style={{ background: token.status.profit.wash, border: `1px solid ${alpha(token.status.profit.fg, 25)}`, color: token.status.profit.fg, padding: "6px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: control */, fontWeight: 700, fontFamily: "monospace", cursor: "pointer" }}
                  >
                    Reopen Ticket
                  </button>
                )}
              </div>
            </div>

            <h2 style={{ color: token.content.primary, fontSize: token.text.section /* was 16: h2 heading */, fontWeight: 900, fontFamily: "monospace", marginBottom: 8 }}>
              {selectedTicket.subject}
            </h2>

            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 14 }}>
              <span style={{ background: STATUS_CONFIG[selectedTicket.status]?.bg || STATUS_CONFIG.open.bg, color: STATUS_CONFIG[selectedTicket.status]?.text || STATUS_CONFIG.open.text, fontSize: token.text.micro /* was 9: chip */, fontWeight: 900, fontFamily: "monospace", padding: "2px 6px", borderRadius: 4 }}>
                {STATUS_CONFIG[selectedTicket.status]?.label || selectedTicket.status.toUpperCase()}
              </span>
              <span style={{ background: PRIORITY_CONFIG[selectedTicket.priority]?.bg || PRIORITY_CONFIG.medium.bg, color: PRIORITY_CONFIG[selectedTicket.priority]?.text || PRIORITY_CONFIG.medium.text, fontSize: token.text.micro /* was 9: chip */, fontWeight: 900, fontFamily: "monospace", padding: "2px 6px", borderRadius: 4, textTransform: "uppercase" }}>
                {selectedTicket.priority}
              </span>
              <span style={{ color: token.content.secondary, fontSize: token.text.small /* was 11: cell */, fontFamily: "monospace" }}>
                Category: {CATEGORIES[selectedTicket.category]?.label || selectedTicket.category}
              </span>
              <span style={{ color: token.content.muted, fontSize: token.text.small /* was 11: cell */, fontFamily: "monospace" }}>
                Created: {new Date(selectedTicket.created_at).toLocaleString()}
              </span>
            </div>

            <div style={{ background: token.surface.inset, border: `1px solid ${token.line.default}`, borderRadius: 8, padding: 14, color: token.content.primary, fontSize: token.text.body /* was 12: sentence */, fontFamily: "monospace", lineHeight: 1.6, whiteSpace: "pre-wrap" }}>
              {selectedTicket.description}
            </div>

            {/* Optional Metadata display */}
            {(selectedTicket.strategy_id || selectedTicket.order_id || selectedTicket.related_feature) && (
              <div style={{ display: "flex", gap: 16, marginTop: 12, color: token.content.muted, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace" }}>
                {selectedTicket.strategy_id && <span>Strategy ID: <code style={{ color: token.brand.base }}>{selectedTicket.strategy_id}</code></span>}
                {selectedTicket.order_id && <span>Order ID: <code style={{ color: token.brand.base }}>{selectedTicket.order_id}</code></span>}
                {selectedTicket.related_feature && <span>Feature: <code style={{ color: token.brand.base }}>{selectedTicket.related_feature}</code></span>}
              </div>
            )}
          </div>

          {/* Conversation Thread */}
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <h3 style={{ color: token.content.primary, fontSize: token.text.title /* was 13: h3 heading */, fontWeight: 900, fontFamily: "monospace", margin: "4px 0" }}>
              CONVERSATION THREAD ({selectedTicket.comments?.length || 0})
            </h3>

            {(!selectedTicket.comments || selectedTicket.comments.length === 0) ? (
              <div style={{ background: token.surface.raised, border: `1px dashed ${token.line.default}`, borderRadius: 8, padding: 24, textAlign: "center", color: token.content.muted, fontSize: token.text.body /* was 11: sentence */, fontFamily: "monospace" }}>
                No replies yet. Our engineering & support team will respond shortly.
              </div>
            ) : (
              selectedTicket.comments.map(c => (
                <div
                  key={c.id}
                  style={{
                    background: c.is_staff ? token.brand.wash : token.surface.raised,
                    // `4D` is the 0.30 alpha this border already carried, now taken off the
                    // brand token instead of a hand-spelled `rgba(0, 212, 255, 0.3)`.
                    border: `1px solid ${c.is_staff ? `${alpha(token.brand.base, 30)}` : token.line.default}`,
                    borderRadius: 8, padding: 14
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <span style={{ color: c.is_staff ? token.brand.base : token.content.primary, fontSize: token.text.small /* was 11: cell */, fontWeight: 900, fontFamily: "monospace" }}>
                        {c.is_staff ? "⚡ VyomQuant Support Team" : "You"}
                      </span>
                      {c.is_staff && (
                        <span style={{ background: token.brand.wash, color: token.brand.base, fontSize: token.text.micro /* was 8: chip */, fontWeight: 900, padding: "1px 5px", borderRadius: 3, fontFamily: "monospace" }}>
                          STAFF
                        </span>
                      )}
                    </div>
                    <span style={{ color: token.content.muted, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace" }}>
                      {new Date(c.created_at).toLocaleString()}
                    </span>
                  </div>

                  <div style={{ color: token.content.primary, fontSize: token.text.body /* was 12: sentence */, lineHeight: 1.6, fontFamily: "monospace", whiteSpace: "pre-wrap" }}>
                    {c.message}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Reply Form */}
          {selectedTicket.status !== 'closed' ? (
            <form onSubmit={handleAddComment} style={{ background: token.surface.raised, border: `1px solid ${token.line.default}`, borderRadius: 10, padding: 16 }}>
              <label htmlFor="support-ticket-reply" style={{ color: token.content.secondary, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace", fontWeight: 700, textTransform: "uppercase", display: "block", marginBottom: 8 }}>
                Post Reply
              </label>
              <textarea
                id="support-ticket-reply"
                value={commentText}
                onChange={e => setCommentText(e.target.value)}
                placeholder="Type your reply or additional diagnostic information..."
                maxLength={2000}
                required
                style={{ width: "100%", background: token.surface.inset, border: `1px solid ${token.line.default}`, color: token.content.primary, padding: "10px 12px", borderRadius: 6, fontSize: token.text.body /* was 11: textarea */, fontFamily: "monospace", outline: "none", minHeight: 90, resize: "vertical", marginBottom: 8 }}
              />
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span style={{ color: token.content.muted, fontSize: token.text.micro /* was 10: label */, fontFamily: "monospace" }}>{commentText.length} / 2000 chars</span>
                <button
                  type="submit"
                  disabled={submittingComment || !commentText.trim()}
                  style={{
                    background: submittingComment || !commentText.trim() ? token.content.muted : token.brand.base,
                    color: token.content.inverse, border: "none", padding: "8px 18px", borderRadius: 6,
                    fontSize: token.text.body /* was 11: control */, fontWeight: 900, fontFamily: "monospace",
                    cursor: submittingComment || !commentText.trim() ? "not-allowed" : "pointer",
                    display: "flex", alignItems: "center", gap: 6
                  }}
                >
                  {submittingComment ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                  Send Reply
                </button>
              </div>
            </form>
          ) : (
            <div style={{ background: token.surface.raised, border: `1px solid ${token.line.default}`, borderRadius: 8, padding: 12, textAlign: "center", color: token.content.muted, fontSize: token.text.body /* was 11: sentence */, fontFamily: "monospace" }}>
              This ticket is closed. Click "Reopen Ticket" above to continue the conversation.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
