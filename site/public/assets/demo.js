(() => {
  const root = document.querySelector('[data-demo]');
  if (!root) return;
  const reveal = root.querySelector('[data-reveal]');
  const answer = root.querySelector('[data-answer]');
  const ratings = root.querySelector('[data-ratings]');
  const result = root.querySelector('[data-result]');
  const reset = root.querySelector('[data-reset]');
  const show = () => {answer.hidden=false;reveal.hidden=true;ratings.hidden=false;reset.hidden=false;result.textContent='';};
  reveal.addEventListener('click',show);
  ratings.querySelectorAll('button').forEach(b => b.addEventListener('click',() => {
    result.textContent=b.dataset.result;
    ratings.hidden=true;
    reset.hidden=false;
  }));
  reset.addEventListener('click',() => {answer.hidden=true;reveal.hidden=false;ratings.hidden=true;reset.hidden=true;result.textContent='';reveal.focus();});
})();
