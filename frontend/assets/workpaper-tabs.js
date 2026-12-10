const WorkpaperTabs = (() => {
  const buttons = group => [...group.querySelectorAll(':scope > button:not([hidden]):not(:disabled)')];

  function selectMode(group, current) {
    const choices = buttons(group);
    const entry = current || choices[0];
    for (const button of choices) {
      button.setAttribute('aria-pressed', String(button === current));
      button.tabIndex = button === entry ? 0 : -1;
    }
  }

  function enableKeys(group) {
    group.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const choices = buttons(group);
      const at = choices.indexOf(event.target);
      if (at < 0) return;
      const count = choices.length;
      const next = {
        ArrowLeft: (at - 1 + count) % count,
        ArrowRight: (at + 1) % count,
        Home: 0,
        End: count - 1
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      choices[next].focus({preventScroll: true});
      if (next !== at) choices[next].click();
    });
  }

  return {selectMode, enableKeys};
})();
