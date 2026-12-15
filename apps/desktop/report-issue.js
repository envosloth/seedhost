(() => {
  'use strict';
  // In-app issue reports: collect a tidy report and hand the built GitHub issue-form URL to the
  // main process, which validates it and opens it in the default browser for review.
  const $ = id => document.getElementById(id);
  const dialog = $('issue-report-dialog'), form = $('issue-report-form');
  if (!dialog || !form) return;
  const feedback = $('issue-report-feedback'), submit = $('issue-report-submit'), typeFieldset = $('issue-types');
  const boxes = () => [...form.querySelectorAll('input[name="issue-type"]')];
  const fields = {
    title: $('issue-report-summary'), description: $('issue-report-description'), steps: $('issue-report-steps'),
    expected: $('issue-report-expected'), server: $('issue-report-server'), extra: $('issue-report-extra'),
  };
  let busy = false;

  function resetFeedback() { feedback.textContent = ''; delete feedback.dataset.tone; }
  function clearInvalid() {
    typeFieldset?.removeAttribute('data-invalid');
    for (const field of Object.values(fields)) field?.removeAttribute('aria-invalid');
  }
  function clearError() {
    if (feedback.dataset.tone === 'error') resetFeedback();
  }
  function showProblem(message, target) {
    feedback.dataset.tone = 'error';
    feedback.textContent = message;
    if (target && 'setAttribute' in target) { target.setAttribute('aria-invalid', 'true'); target.focus?.(); }
  }
  function cleanError(error) {
    const raw = String(error?.message || error || '');
    return raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '').replace(/^Error:\s*/, '').trim() || 'GitHub could not be opened.';
  }
  function setBusy(on) {
    busy = on;
    submit.disabled = on;
    form.setAttribute('aria-busy', String(on));
    const label = submit.querySelector('[data-submit-label]');
    if (label) label.textContent = on ? 'Opening GitHub…' : 'Open on GitHub';
  }
  function open() {
    if (dialog.open) return;
    resetFeedback(); clearInvalid();
    dialog.showModal();
    requestAnimationFrame(() => (boxes()[0] || fields.title)?.focus());
  }
  function close() { if (!busy && dialog.open) dialog.close(); }

  $('open-issue-report')?.addEventListener('click', open);
  $('issue-report-close')?.addEventListener('click', close);
  $('issue-report-cancel')?.addEventListener('click', close);
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
  for (const box of boxes()) box.addEventListener('change', () => { typeFieldset?.removeAttribute('data-invalid'); clearError(); });
  for (const field of Object.values(fields)) field?.addEventListener('input', () => { field.removeAttribute('aria-invalid'); clearError(); });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    resetFeedback(); clearInvalid();
    const types = boxes().filter(box => box.checked).map(box => box.value);
    const value = key => fields[key]?.value.trim() ?? '';
    const title = value('title'), description = value('description');
    if (!types.length) {
      if (typeFieldset) typeFieldset.dataset.invalid = 'true';
      feedback.dataset.tone = 'error';
      feedback.textContent = 'Choose at least one issue type.';
      boxes()[0]?.focus();
      return;
    }
    if (!title) return showProblem('Add a short title.', fields.title);
    if (!description) return showProblem('Describe what happened.', fields.description);
    const payload = {
      types, title, description, steps: value('steps'), expected: value('expected'), server: value('server'), extra: value('extra'),
    };
    setBusy(true);
    try {
      await window.seedhost.call('openIssueReport', payload);
      feedback.dataset.tone = 'success';
      feedback.textContent = 'GitHub opened in your browser. Review it and press Create issue.';
    } catch (error) {
      feedback.dataset.tone = 'error';
      feedback.textContent = 'Couldn’t open GitHub. ' + cleanError(error);
    } finally {
      setBusy(false);
    }
  });
})();
