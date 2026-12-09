(() => {
    const id = new URLSearchParams(location.search).get('id');
    const button = document.getElementById('openShortDrama');
    if (!id || !button) return;
    fetch('/api/canvases/' + encodeURIComponent(id) + '/meta', {cache:'no-store'})
        .then(response => response.ok ? response.json() : null)
        .then(data => { if (data?.short_drama) button.hidden = false; })
        .catch(() => {});
    button.addEventListener('click', () => {
        const url = '/static/short-drama.html?v=0.23.37&id=' + encodeURIComponent(id);
        if (window.parent !== window) window.parent.postMessage({type:'open-page',page:'short-drama',url},location.origin);
        else location.href = url;
    });
})();
