// Se o app (módulo) não montar em 6 s, mostra o aviso em vez de deixar a tela vazia.
setTimeout(function () {
  var aviso = document.getElementById('pcl-aviso');
  if (aviso && document.querySelector('.pcl-inicio')) aviso.hidden = false;
}, 6000);
