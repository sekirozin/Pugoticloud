pub mod atualizacao;
#[cfg(feature = "desktop")]
mod desktop;
pub mod servidor;
#[cfg(feature = "desktop")]
pub use desktop::run;

pub mod sync;
pub mod icones;
