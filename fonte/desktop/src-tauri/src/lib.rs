pub mod atualizacao;
#[cfg(feature = "desktop")]
mod desktop;
#[cfg(feature = "desktop")]
mod win_helpers;
pub mod servidor;
#[cfg(feature = "desktop")]
pub use desktop::run;

pub mod cloud_files;
pub mod sync;
pub mod icones;
