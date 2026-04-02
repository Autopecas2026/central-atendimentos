import React, { useState } from 'react';

const CompactCardList = ({ data }) => {
  const [expandedIndex, setExpandedIndex] = useState(null);

  const toggleExpand = (index) => {
    setExpandedIndex(expandedIndex === index ? null : index);
  };

  return (
    <div className="card-list">
      {data.map((item, index) => (
        <div key={index} className={`card ${expandedIndex === index ? 'expanded' : ''}`} onClick={() => toggleExpand(index)}>
          <div className="card-header">
            <h3>{item.Cliente}</h3>
            <p>{item.Licença} | {item.TempoAberto}</p>
          </div>
          {expandedIndex === index && (
            <div className="card-details">
              <p>Analista: {item.Analista}</p>
              <p>Celular: {item.Celular}</p>
              <p>Classificação: {item.Classificação}</p>
              <p>Demanda: {item.Demanda}</p>
              <p>Etapa: {item.Etapa}</p>
              <p>Tentativas: {item.Tentativas}</p>
              <p>Prazo: {item.Prazo4h}</p>
              <p>Ações: {item.Ações}</p>
            </div>
          )}
        </div>
      ))}
    </div>
  );
};

export default CompactCardList;